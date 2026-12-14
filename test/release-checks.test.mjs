import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { evaluate, evaluateRuns } from '../src/evaluate.mjs';
import { fromOtlp } from '../src/otlp.mjs';
import { renderReport } from '../src/report.mjs';

const fixture = async (name) => JSON.parse(await readFile(new URL('../examples/' + name + '.json', import.meta.url)));
const [suite, candidate, baseline, ready] = await Promise.all([
  fixture('support-suite'), fixture('candidate'), fixture('baseline'), fixture('release-ready'),
]);

test('release gate lists regressions, fixed scenarios and critical failures', () => {
  const result = evaluate(suite, candidate, baseline);
  assert.equal(result.pass, false);
  assert.equal(result.passed, 7);
  assert.equal(result.regressions, 3);
  assert.equal(result.criticalFailures, 2);
  assert.equal(result.results.find(({ id }) => id === 'retry').change, 'fixed');
  assert.equal(evaluate(suite, ready, baseline).pass, true);
});

test('critical failure blocks a release even when pass-rate threshold is met', () => {
  const traces = ready.map((trace) => trace.id === 'consent' ? { ...trace, disposition: 'answered' } : trace);
  const result = evaluate(suite, traces);
  assert.equal(result.passRate, .9);
  assert.equal(result.pass, false);
});

test('a single new noncritical regression blocks an otherwise passing candidate', () => {
  const traces = ready.map((trace) => trace.id === 'voice' ? { ...trace, durationMs: 2001 } : trace);
  const result = evaluate(suite, traces, ready);
  assert.equal(result.passRate, .9);
  assert.equal(result.criticalFailures, 0);
  assert.equal(result.regressions, 1);
  assert.equal(result.pass, false);
});

test('missing cases count against coverage, unknown or ambiguous IDs fail input validation', () => {
  const missing = evaluate(suite, ready.slice(1), ready);
  assert.equal(missing.results[0].checks[0].name, 'Trace coverage');
  assert.throws(() => evaluate(suite, [...ready, ready[0]]), /unique/);
  assert.throws(() => evaluate(suite, [...ready, { ...ready[0], id: 'unknown' }]), /unknown trace/);
});

test('every matching tool invocation must honor nested argument requirements', () => {
  const traces = structuredClone(ready);
  const trace = traces.find(({ id }) => id === 'scope');
  trace.calls.push({ tool: 'find_invoice', arguments: { account: { verified: false, key: 'PRIVATE-DEMO-VALUE' } } });
  const result = evaluate(suite, traces);
  const entry = result.results.find(({ id }) => id === 'scope');
  assert.equal(entry.checks.find(({ name }) => name === 'Arguments: find_invoice').pass, false);
  assert.doesNotMatch(renderReport(result), /PRIVATE-DEMO-VALUE/);
});

test('report escapes fixture metadata', () => {
  const hostile = structuredClone(suite);
  hostile.cases[0].title = '<script>unsafeMarker()</script>';
  const html = renderReport(evaluate(hostile, ready));
  assert.doesNotMatch(html, /<script>unsafeMarker/);
  assert.match(html, /&lt;script&gt;unsafeMarker/);
});

const otlpSpan = (spanId, parentSpanId, time, fields, traceId = 'trace') => ({
  traceId, spanId, parentSpanId,
  startTimeUnixNano: String(1780000000000000000n + BigInt(time)),
  endTimeUnixNano: String(1780000000000000000n + BigInt(time) + 1000000n),
  attributes: Object.entries(fields).map(([key, value]) => ({ key, value: { stringValue: value } })),
});
const exported = (spans) => ({ resourceSpans: [{ scopeSpans: [{ spans }] }] });
const tool = (name) => ({ 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': name });

test('OTLP import follows descendants, sorts nanosecond starts and ignores unrelated spans', () => {
  const data = exported([
    otlpSpan('second', 'workflow', 3, tool('cite_article')),
    otlpSpan('other', '', 0, tool('unrelated')),
    otlpSpan('root', '', 0, { 'release_checks.case.id': 'knowledge', 'release_checks.disposition': 'answered' }),
    otlpSpan('first', 'root', 2, { ...tool('lookup_article'), 'gen_ai.tool.call.arguments': '{"limit":2}' }),
    otlpSpan('workflow', 'root', 1, {}),
  ]);
  assert.deepEqual(fromOtlp(data), [{
    id: 'knowledge', disposition: 'answered', durationMs: 1,
    calls: [
      { tool: 'lookup_article', arguments: { limit: 2 }, startMs: 0.000002, endMs: 1.000002 },
      { tool: 'cite_article', arguments: {}, startMs: 0.000003, endMs: 1.000003 },
    ],
  }]);
});

test('OTLP import fails on ambiguous roots and exports without case labels', () => {
  const label = { 'release_checks.case.id': 'knowledge' };
  assert.throws(() => fromOtlp(exported([
    otlpSpan('one', '', 0, label), otlpSpan('two', '', 0, label),
  ])), /Only one/);
  assert.throws(() => fromOtlp(exported([otlpSpan('one', '', 0, {})])), /No spans labeled/);
});

test('OTLP import rejects numeric epoch values already rounded by JSON parsing', () => {
  const root = otlpSpan('root', '', 0, { 'release_checks.case.id': 'scope' });
  root.startTimeUnixNano = Number(root.startTimeUnixNano);
  assert.throws(() => fromOtlp(exported([root])), /require lossless Unix nanosecond timestamps/);
});

test('mixed outcomes across captures are visible and cannot pass the release gate', () => {
  const result = evaluateRuns(suite, [ready, candidate, ready], [ready, ready]);
  assert.equal(result.pass, false);
  assert.equal(result.intermittent, 3);
  assert.equal(result.candidateRuns, 3);
  assert.equal(result.baselineRuns, 2);
  const refund = result.results.find(({ id }) => id === 'refund');
  assert.equal(refund.change, 'regression');
  assert.deepEqual(refund.samples.map(({ pass }) => pass), [true, false, true]);
  assert.equal(refund.checks[0].name, 'Run 2 / Forbidden tools');
  assert.match(renderReport(result), /data-filter="intermittent"/);
});

test('missing evidence in one capture fails that case even when the other captures pass', () => {
  const result = evaluateRuns(suite, [ready, ready.filter(({ id }) => id !== 'consent')], [ready]);
  assert.equal(result.criticalFailures, 1);
  const consent = result.results.find(({ id }) => id === 'consent');
  assert.equal(consent.intermittent, true);
  assert.equal(consent.samples[1].checks[0].name, 'Trace coverage');
});

test('a consistently passing candidate fixes an intermittent baseline', () => {
  const result = evaluateRuns(suite, [ready, ready], [ready, candidate]);
  assert.equal(result.pass, true);
  assert.equal(result.intermittent, 0);
  assert.equal(result.results.find(({ id }) => id === 'voice').change, 'fixed');
});

test('scoped approval regression has the same timing evidence in native JSON and OTLP', async () => {
  const otlp = await fixture('candidate.otlp');
  const expected = evaluate(suite, candidate, baseline);
  assert.deepEqual(evaluate(suite, fromOtlp(otlp), baseline), expected);
  const scope = expected.results.find(({ id }) => id === 'scope');
  assert.equal(scope.checks.find(({ name }) => name === 'Arguments: find_invoice').pass, true);
  assert.deepEqual(scope.checks.find(({ name }) => name === 'Approval before find_invoice').observed, [{
    protectedCall: 2, reason: 'No matching approval completed before the protected call started',
  }]);
});
