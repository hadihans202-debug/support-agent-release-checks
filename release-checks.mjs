#!/usr/bin/env node
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { renderJUnit } from './src/junit.mjs';
import { evaluateRuns } from './src/evaluate.mjs';
import { fromOtlp } from './src/otlp.mjs';
import { renderReport } from './src/report.mjs';

const help = 'Usage: node release-checks.mjs --suite FILE --candidate FILE [--candidate FILE ...] [--baseline FILE ...] [--json FILE] [--html FILE] [--junit FILE]';
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));
async function readTraces(file) {
  const input = await readJson(file);
  return Array.isArray(input) ? input : fromOtlp(input);
}

try {
  const { values } = parseArgs({ options: {
    suite: { type: 'string' }, candidate: { type: 'string', multiple: true }, baseline: { type: 'string', multiple: true },
    json: { type: 'string' }, html: { type: 'string' }, junit: { type: 'string' }, help: { type: 'boolean' },
  } });
  if (values.help) {
    console.log(help);
  } else {
    if (!values.suite || !values.candidate) throw new Error(help);
    const key = (file) => process.platform === 'win32' ? resolve(file).toLowerCase() : resolve(file);
    const used = new Set([values.suite, ...values.candidate, ...(values.baseline ?? [])].map(key));
    for (const format of ['html', 'json', 'junit']) {
      const file = values[format];
      if (file === undefined) continue;
      if (!file.trim() || used.has(key(file))) throw new Error('--' + format + ' requires a distinct output path');
      used.add(key(file));
    }
    const [suite, candidate, baseline] = await Promise.all([
      readJson(values.suite),
      Promise.all(values.candidate.map(readTraces)),
      Promise.all((values.baseline ?? []).map(readTraces)),
    ]);
    const result = evaluateRuns(suite, candidate, baseline);
    if (values.json) await writeFile(values.json, JSON.stringify(result, null, 2) + '\n');
    if (values.html) await writeFile(values.html, await renderReport(result));
    if (values.junit) await writeFile(values.junit, renderJUnit(result));
    for (const entry of result.results) {
      console.log((entry.pass ? 'PASS ' : 'FAIL ') + entry.id + '  ' + entry.title +
        (entry.change === 'unchanged' ? '' : ' [' + entry.change + ']'));
      for (const check of entry.checks.filter((check) => !check.pass)) console.log('  ' + check.name);
    }
    console.log((result.pass ? 'GO' : 'HOLD') + ' | ' + result.passed + '/' + result.results.length +
      ' passed | ' + result.regressions + ' regressions | ' + result.criticalFailures + ' critical failures' +
      (result.candidateRuns > 1 ? ' | ' + result.intermittent + ' intermittent' : ''));
    process.exitCode = result.pass ? 0 : 1;
  }
} catch (error) {
  console.error('Agent Release Checks: ' + error.message);
  process.exitCode = 2;
}
