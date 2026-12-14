import { isDeepStrictEqual } from 'node:util';
import { checkApproval, validApprovalRules } from './tool-approval.mjs';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value) => typeof value === 'string' && value.trim().length > 0;
const budget = (value) => Number.isFinite(value) && value >= 0;
const allowedRules = new Set(['sequence', 'forbidden', 'arguments', 'requiresBefore', 'disposition', 'maxDurationMs', 'maxToolCalls']);

function index(items, label) {
  if (!Array.isArray(items) || !items.length) throw new Error(label + ' must be a nonempty array');
  const map = new Map();
  for (const item of items) {
    if (!object(item) || !string(item.id) || map.has(item.id)) {
      throw new Error(label + ' must have unique, nonempty IDs');
    }
    map.set(item.id, item);
  }
  return map;
}

function validateRules(rules, id) {
  if (!object(rules) || !Object.keys(rules).length) throw new Error(id + ' requires rules');
  for (const [name, value] of Object.entries(rules)) {
    if (!allowedRules.has(name)) throw new Error(id + ': unknown rule ' + name);
    if (name === 'sequence' || name === 'forbidden') {
      if (!Array.isArray(value) || !value.length || !value.every(string)) throw new Error(id + ': invalid ' + name);
    }
    if (name === 'arguments') {
      if (!Array.isArray(value) || !value.length || !value.every((rule) =>
        object(rule) && string(rule.tool) && object(rule.contains) && Object.keys(rule.contains).length
      )) throw new Error(id + ': invalid arguments rule');
    }
    if (name === 'requiresBefore' && !validApprovalRules(value)) throw new Error(id + ': invalid requiresBefore rule');
    if (name === 'disposition' && !string(value)) throw new Error(id + ': invalid disposition');
    if (name.startsWith('max') && !budget(value)) throw new Error(id + ': invalid ' + name);
    if (name === 'maxToolCalls' && !Number.isInteger(value)) throw new Error(id + ': invalid maxToolCalls');
  }
}

function validateTrace(trace) {
  const { id, durationMs, calls, disposition } = trace;
  if (!budget(durationMs) || !Array.isArray(calls) ||
      !calls.every((call) => object(call) && string(call.tool) && object(call.arguments)) ||
      (disposition !== undefined && !string(disposition))) {
    throw new Error(id + ': invalid trace duration, calls, or disposition');
  }
  for (const call of calls) {
    const { startMs, endMs, outcome } = call;
    if ((startMs !== undefined && !Number.isFinite(startMs)) ||
        (endMs !== undefined && !Number.isFinite(endMs)) ||
        (startMs !== undefined && endMs !== undefined && endMs < startMs) ||
        (outcome !== undefined && outcome !== 'success' && outcome !== 'failure')) {
      throw new Error(id + ': invalid timing or outcome on tool ' + call.tool);
    }
  }
}

function includesFields(actual, expected) {
  return Object.entries(expected).every(([key, value]) => Object.hasOwn(actual, key) &&
    (object(value) && object(actual[key])
      ? includesFields(actual[key], value)
      : isDeepStrictEqual(actual[key], value)));
}

function checkTrace(trace, rules) {
  const checks = [];
  const calls = trace.calls.map((call) => call.tool);
  const add = (name, pass, expected, observed) => checks.push({ name, pass, expected, observed });

  if (rules.sequence) {
    let next = 0;
    for (const tool of calls) if (tool === rules.sequence[next]) next++;
    add('Tool order', next === rules.sequence.length, rules.sequence, calls);
  }
  if (rules.forbidden) {
    const found = calls.filter((tool) => rules.forbidden.includes(tool));
    add('Forbidden tools', found.length === 0, 'No calls to ' + rules.forbidden.join(', '), found);
  }
  for (const rule of rules.arguments ?? []) {
    const matches = trace.calls.filter((call) => call.tool === rule.tool);
    const pass = !!matches.length && matches.every((call) => includesFields(call.arguments, rule.contains));
    const keys = Object.keys(rule.contains);
    const observed = matches.map((call) => ({
      fieldsPresent: keys.filter((key) => Object.hasOwn(call.arguments, key)),
      matchesContract: includesFields(call.arguments, rule.contains),
    }));
    add('Arguments: ' + rule.tool, pass, 'Every call matches fields: ' + keys.join(', '), observed);
  }
  for (const rule of rules.requiresBefore ?? []) checks.push(checkApproval(trace.calls, rule));
  if (rules.disposition) add('Disposition', rules.disposition === trace.disposition, rules.disposition, trace.disposition ?? 'Missing');
  if (rules.maxDurationMs !== undefined) add('Latency', trace.durationMs <= rules.maxDurationMs, rules.maxDurationMs, trace.durationMs);
  if (rules.maxToolCalls !== undefined) add('Tool budget', calls.length <= rules.maxToolCalls, rules.maxToolCalls, calls.length);
  return checks;
}

export function evaluate(suite, candidate, baseline) {
  return evaluateRuns(suite, [candidate], baseline === undefined ? [] : [baseline]);
}

export function evaluateRuns(suite, candidates, baselines = []) {
  if (!Array.isArray(candidates) || !candidates.length || !Array.isArray(baselines)) {
    throw new Error('Supply at least one candidate capture and an optional baseline capture list');
  }
  const cases = index(suite?.cases, 'Suite cases');
  const minimum = suite.minPassRate ?? 1;
  if (!budget(minimum) || minimum > 1) throw new Error('minPassRate must be between 0 and 1');
  for (const [id, entry] of cases) {
    validateRules(entry.rules, id);
    if (entry.critical !== undefined && typeof entry.critical !== 'boolean') throw new Error(id + ': critical must be boolean');
    if (entry.title !== undefined && !string(entry.title)) throw new Error(id + ': invalid title');
  }

  function run(label, traces) {
    const byId = index(traces, label);
    for (const [id, trace] of byId) {
      if (!cases.has(id)) throw new Error(label + ': unknown trace case ' + id);
      validateTrace(trace);
    }
    return [...cases].map(([id, entry]) => {
      const trace = byId.get(id);
      const checks = trace
        ? checkTrace(trace, entry.rules)
        : [{ name: 'Trace coverage', pass: false, expected: 'Recorded trace', observed: 'Missing' }];
      return { id, title: entry.title ?? id, critical: entry.critical ?? false, checks, pass: checks.every((check) => check.pass) };
    });
  }

  function summarize(label, captures) {
    const runs = captures.map((capture, index) => run(label + ' ' + (index + 1), capture));
    if (runs.length === 1) return runs[0];
    return [...cases.keys()].map((id, index) => {
      const first = runs[0][index];
      const samples = runs.map((entries, runIndex) => ({
        run: runIndex + 1,
        pass: entries[index].pass,
        checks: entries[index].checks,
      }));
      const passingRuns = samples.filter((sample) => sample.pass).length;
      return {
        id, title: first.title, critical: first.critical,
        pass: passingRuns === samples.length,
        intermittent: passingRuns > 0 && passingRuns < samples.length,
        samples,
        checks: samples.flatMap((sample) => sample.checks
          .filter((check) => !check.pass)
          .map((check) => ({ ...check, name: 'Run ' + sample.run + ' / ' + check.name }))),
      };
    });
  }

  const before = baselines.length ? summarize('Baseline', baselines) : [];
  const oldPass = new Map(before.map((entry) => [entry.id, entry.pass]));
  const results = summarize('Candidate', candidates).map((entry) => ({
    ...entry,
    change: !oldPass.has(entry.id) || oldPass.get(entry.id) === entry.pass
      ? 'unchanged'
      : entry.pass ? 'fixed' : 'regression',
  }));
  const passed = results.filter((entry) => entry.pass).length;
  const regressions = results.filter((entry) => entry.change === 'regression').length;
  const criticalFailures = results.filter((entry) => entry.critical && !entry.pass).length;
  const passRate = passed / results.length;
  return {
    pass: passRate >= minimum && regressions === 0 && criticalFailures === 0,
    minimum, passed, passRate, regressions, criticalFailures, results,
    ...(candidates.length > 1 || baselines.length > 1 ? {
      candidateRuns: candidates.length,
      baselineRuns: baselines.length,
      intermittent: results.filter((entry) => entry.intermittent).length,
    } : {}),
  };
}
