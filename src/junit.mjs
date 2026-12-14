// XML 1.0 excludes control codes and unpaired surrogates even in escaped text.
function xml(value) {
  return String(value).replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '\uFFFD')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&apos;')
    .replaceAll('\n', '&#10;').replaceAll('\r', '&#13;').replaceAll('\t', '&#9;');
}

export function renderJUnit(report) {
  const { results, passed, criticalFailures, regressions, minimum } = report;
  const properties = {
    verdict: report.pass ? 'GO' : 'HOLD', minimum, criticalFailures, regressions,
    intermittent: report.intermittent ?? 0, candidateRuns: report.candidateRuns ?? 1,
  };
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuite name="Agent Release Checks" tests="${results.length}" failures="${results.length - passed}" errors="0" skipped="0">`,
    '  <properties>',
    ...Object.entries(properties).map(([name, value]) => `    <property name="${name}" value="${value}"/>`),
    '  </properties>',
  ];
  for (const entry of results) {
    lines.push(`  <testcase classname="support" name="${xml(entry.id)}">`);
    const labels = [entry.title, entry.change, entry.critical && 'critical', entry.intermittent && 'intermittent'];
    if (!entry.pass) {
      const failures = entry.checks.filter((check) => !check.pass);
      const message = failures.map((check) => check.name).join(', ');
      const details = failures.map(({ name, expected, observed }) =>
        `${name}: expected ${JSON.stringify(expected)}, observed ${JSON.stringify(observed)}`).join('\n');
      lines.push(`    <failure type="${entry.change === 'regression' ? 'Regression' : 'Assertion'}" message="${xml(message)}">${xml(details)}</failure>`);
    }
    lines.push(`    <system-out>${xml(labels.filter(Boolean).join(' | '))}</system-out>`, '  </testcase>');
  }
  return [...lines, '</testsuite>', ''].join('\n');
}
