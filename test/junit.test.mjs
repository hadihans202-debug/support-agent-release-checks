import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { evaluate } from '../src/evaluate.mjs';
import { renderJUnit } from '../src/junit.mjs';

const run = (...args) => spawnSync(process.execPath, [
  'release-checks.mjs', '--suite', 'examples/support-suite.json', '--baseline', 'examples/baseline.json',
  '--candidate', 'examples/release-ready.json', ...args,
], { cwd: new URL('../', import.meta.url), encoding: 'utf8' });

test('CLI preserves the verdict and aggregates intermittent failures by case ID', async (context) => {
  const dir = await mkdtemp(join(tmpdir(), 'release-junit-'));
  context.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'results.xml');
  assert.equal(run('--junit', file).status, 0);
  assert.match(await readFile(file, 'utf8'), /tests="10" failures="0"/);
  assert.equal(run('--candidate', 'examples/candidate.otlp.json', '--junit', file).status, 1);
  const xml = await readFile(file, 'utf8');
  assert.equal(xml.match(/<testcase /g).length, 10);
  assert.equal(xml.match(/<failure /g).length, 3);
  assert.match(xml, /name="verdict" value="HOLD"/);
  assert.match(xml, /name="intermittent" value="3"/);
  assert.match(xml, /type="Regression" message="Run 2 \/ Forbidden tools"/);
  assert.match(xml, /No matching approval completed/);
});

test('JUnit keeps failed assertions visible when the pass threshold allows GO', () => {
  const id = 'a"<&\n😀';
  const suite = { minPassRate: 0, cases: [{ id, title: 'x\u0001\ud800', rules: {
    arguments: [{ tool: 'read', contains: { account: 'private-expected' } }],
  } }] };
  const xml = renderJUnit(evaluate(suite, [{ id, durationMs: 0, calls: [
    { tool: 'read', arguments: { account: 'private-observed' } },
  ] }]));
  assert.match(xml, /name="verdict" value="GO"/);
  assert.match(xml, /failures="1"/);
  assert.match(xml, /a&quot;&lt;&amp;&#10;😀/);
  assert.match(xml, /x��/);
  assert.doesNotMatch(xml, /private-/);
});

test('rejects output path collisions before creating reports', () => {
  const result = run('--json', 'out.xml', '--junit', './out.xml');
  assert.equal(result.status, 2);
  assert.match(result.stderr, /distinct output path/);
});
