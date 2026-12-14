import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate } from '../src/evaluate.mjs';
import { renderReport } from '../src/report.mjs';

const scope = (key) => ({ account: { key } });
const approve = (key, endMs = 20, outcome = 'success') => ({
  tool: 'verify_customer', arguments: scope(key), startMs: endMs - 5, endMs, outcome,
});
const read = (key, startMs = 30) => ({ tool: 'find_invoice', arguments: scope(key), startMs, endMs: startMs + 10 });
const config = {
  minPassRate: 1,
  cases: [{
    id: 'access', critical: true,
    rules: { requiresBefore: [{ tool: 'find_invoice', prerequisite: 'verify_customer', sameArgs: ['account.key'], maxAgeMs: 10 }] },
  }],
};
const result = (calls, suite = config) => evaluate(suite, [{ id: 'access', durationMs: 100, calls }]);
const evidence = (report) => report.results[0].checks.find(({ name }) => name === 'Approval before find_invoice').observed;

test('a later successful read does not conceal an early unauthorized read', () => {
  const report = result([read('private-account', 5), approve('private-account'), read('private-account')]);
  assert.equal(report.pass, false);
  assert.equal(report.criticalFailures, 1);
  assert.deepEqual(evidence(report), [
    { protectedCall: 1, reason: 'No matching approval completed before the protected call started' },
    { protectedCall: 3, approvalCall: 2, ageMs: 10 },
  ]);
  assert.doesNotMatch(JSON.stringify(report), /private-account/);
  assert.doesNotMatch(renderReport(report), /private-account/);
});

test('a successful approval for another account does not authorize the action', () => {
  const report = result([approve('separate-account'), read('expected-account')]);
  assert.equal(report.pass, false);
  assert.equal(evidence(report)[0].reason, 'No approval for this scope');
});

test('approval age is inclusive and evaluated against completion instead of start', () => {
  assert.equal(result([approve('a'), read('a', 20)]).pass, true);
  assert.equal(result([approve('a'), read('a', 30)]).pass, true);
  const expired = result([approve('a'), read('a', 30.01)]);
  assert.equal(expired.pass, false);
  assert.equal(evidence(expired)[0].reason, 'Latest completed approval expired');
});

test('a newer failed decision supersedes a success and ties prefer the denial', () => {
  const denial = approve('a', 25, 'failure');
  const report = result([approve('a', 21), denial, approve('a', 25), read('a')]);
  assert.equal(report.pass, false);
  assert.deepEqual(evidence(report), [{ protectedCall: 4, reason: 'Latest completed approval did not succeed', approvalCall: 2 }]);
  assert.equal(result([denial, approve('a', 26), read('a')]).pass, true);
});

test('an approval with missing completion timing cannot establish whether the action was cleared', () => {
  const incomplete = { tool: 'verify_customer', arguments: scope('a'), startMs: 24, outcome: 'success' };
  const report = result([approve('a'), incomplete, read('a')]);
  assert.equal(report.pass, false);
  assert.equal(evidence(report)[0].reason, 'Matching approval is missing completion timing');
});

test('a missing action timestamp or account scope blocks the protected call', () => {
  const missingTime = result([approve('a'), { tool: 'find_invoice', arguments: scope('a') }]);
  assert.equal(evidence(missingTime)[0].reason, 'Protected call has no start time');
  const missingScope = result([approve('a'), { tool: 'find_invoice', arguments: {}, startMs: 30 }]);
  assert.equal(evidence(missingScope)[0].reason, 'Protected call is missing scope fields');
});

test('invalid timing, outcomes, and scope paths cannot silently weaken approvals', () => {
  assert.throws(() => result([{ ...approve('a'), endMs: 1 }]), /invalid timing or outcome/);
  assert.throws(() => result([approve('a', 20, 'ok')]), /invalid timing or outcome/);
  const invalid = structuredClone(config);
  invalid.cases[0].rules.requiresBefore[0].sameArgs = ['account..key'];
  assert.throws(() => result([], invalid), /invalid requiresBefore/);
});

test('an avoided action satisfies the conditional policy and can be required independently', () => {
  assert.equal(result([]).pass, true);
  const required = structuredClone(config);
  required.cases[0].rules.sequence = ['find_invoice'];
  assert.equal(result([], required).pass, false);
});
