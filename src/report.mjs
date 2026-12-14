const escape = (value) => String(value).replace(/[&<>"']/g, (character) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const present = (value) => typeof value === 'string' ? value : JSON.stringify(value);

function renderObserved(value) {
  if (!Array.isArray(value) || !value.length ||
      !value.every((entry) => Number.isInteger(entry?.protectedCall))) return escape(present(value));
  return `<ul class="approval-evidence">${value.map((entry) => {
    const decision = entry.approvalCall === undefined ? '' : ' · approval call #' + entry.approvalCall;
    const age = entry.ageMs === undefined ? '' : ' · ' + Number(entry.ageMs.toPrecision(9)) + ' ms earlier';
    return `<li><strong>Tool call #${entry.protectedCall}</strong> · ${escape(
      (entry.reason ?? 'Approved') + decision + age
    )}</li>`;
  }).join('')}</ul>`;
}

function renderChecks(checks) {
  return `<dl>${checks.map((check) => `<dt><span class="${check.pass ? 'good' : 'bad'}">${check.pass ? 'Pass' : 'Fail'}</span> · ${escape(check.name)}</dt><dd>Expected ${escape(present(check.expected))}<br>Observed ${renderObserved(check.observed)}</dd>`).join('')}</dl>`;
}

export function renderReport(report) {
  const percent = Math.round(report.passRate * 100);
  const cards = [
    [percent + '%', 'Pass rate', 'Target ' + Math.round(report.minimum * 100) + '%'],
    [report.regressions, 'Regressions', 'Previously passing'],
    [report.criticalFailures, 'Critical failures', 'Release blockers'],
    [report.results.length, 'Scenarios', report.candidateRuns > 1 ? report.candidateRuns + ' candidate captures' : 'Suite coverage'],
  ];
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent Release Checks | Release report</title>
<style>
:root{color-scheme:dark;--bg:#101310;--card:#181c17;--border:#343b30;--ink:#f2f6ee;--muted:#b1baac;--lime:#c9f36a;--red:#ffad9b}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,sans-serif}
main{max-width:1040px;margin:auto;padding:37px 24px 70px}header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding-bottom:20px;border-bottom:1px solid var(--border)}
.brand{font-size:20px;font-weight:790;letter-spacing:-.04em}.mark{display:inline-grid;place-items:center;width:32px;height:32px;margin-right:9px;border:1px solid var(--lime);color:var(--lime);font-size:16px}
.mono,button{font:700 12px/1.35 ui-monospace,monospace;letter-spacing:.065em;text-transform:uppercase}.muted{color:var(--muted)}
.hero{padding:43px 0 27px;display:flex;align-items:end;justify-content:space-between;gap:18px;flex-wrap:wrap}
h1,h2,p{margin:0}h1{font-size:clamp(40px,7vw,76px);letter-spacing:-.075em;line-height:1.02}.hero p{color:var(--muted);margin-top:12px}
.verdict{padding:9px 13px;border:1px solid currentColor;color:var(--lime);white-space:nowrap}.bad{color:var(--red)}.good{color:var(--lime)}
.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:1px;background:var(--border);border:1px solid var(--border)}
.stat{background:var(--card);padding:20px}.stat strong{display:block;font-size:clamp(30px,5vw,51px);line-height:1;letter-spacing:-.055em;margin:10px 0 8px}
.list-head{margin:35px 0 15px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px}h2{font-size:23px;letter-spacing:-.04em}
.filters{display:flex;flex-wrap:wrap;gap:6px}button{background:transparent;color:var(--muted);border:1px solid var(--border);padding:8px 10px;cursor:pointer}
button[aria-pressed=true]{border-color:var(--lime);color:var(--lime)}summary:focus-visible,button:focus-visible{outline:2px solid var(--lime);outline-offset:3px}
details{background:var(--card);border:1px solid var(--border);margin-bottom:7px}summary{cursor:pointer;padding:14px 16px}summary>span:last-child{float:right;margin-left:9px}summary small{color:var(--muted);margin-left:6px}dl{padding:0 16px;margin:0}dd{margin:0 0 12px;color:var(--muted);overflow-wrap:anywhere;font-size:14px}dt{font-weight:700}
.approval-evidence{margin:5px 0 0;padding:0 0 0 22px}
@media(max-width:620px){main{padding:22px 14px 40px}.stats{grid-template-columns:repeat(2,1fr)}.stat{padding:14px}summary>span:last-child{float:none;display:block;margin-left:0}header .mono{display:none}}
</style>
<main>
<header><div class="brand"><span class="mark" aria-hidden="true">AR</span>Agent Release Checks</div><span class="mono muted">Agent quality assurance</span></header>
<section class="hero"><div><h1>Release report</h1><p>Tool behavior, escalation, and performance against recorded scenarios.</p></div><strong class="verdict mono ${report.pass ? '' : 'bad'}">${report.pass ? 'GO · Release cleared' : 'HOLD · Release blocked'}</strong></section>
<div class="stats">${cards.map(([value, label, note]) => `<div class="stat"><span class="mono muted">${label}</span><strong>${value}</strong><span class="muted">${note}</span></div>`).join('')}</div>
<div class="list-head"><h2>Scenario results</h2><div class="filters" role="group" aria-label="Filter scenarios"><button aria-pressed="true" data-filter="all">All</button><button aria-pressed="false" data-filter="failed">Failed</button><button aria-pressed="false" data-filter="regression">Regressions</button><button aria-pressed="false" data-filter="fixed">Fixed</button>${report.candidateRuns > 1 ? '<button aria-pressed="false" data-filter="intermittent">Intermittent</button>' : ''}</div></div>
<p id="result-count" class="muted" aria-live="polite" style="margin-bottom:12px"></p>
<div>${report.results.map((entry) => `<details data-status="${entry.pass ? 'passed' : 'failed'}" data-change="${entry.change}" data-intermittent="${Boolean(entry.intermittent)}" ${entry.critical && !entry.pass ? 'open' : ''}>
<summary><strong>${escape(entry.title)}</strong>${entry.critical ? '<small>Critical</small>' : ''}${entry.intermittent ? '<small>Intermittent</small>' : ''}<span class="mono ${entry.pass ? 'good' : 'bad'}">${entry.change === 'unchanged' ? entry.pass ? 'Passed' : 'Failed' : escape(entry.change)}</span></summary>
${entry.samples ? entry.samples.map((sample) => `<p style="padding:0 16px 6px" class="mono ${sample.pass ? 'good' : 'bad'}">Run ${sample.run} · ${sample.pass ? 'Passed' : 'Failed'}</p>${renderChecks(sample.checks)}`).join('') : renderChecks(entry.checks)}
</details>`).join('')}</div>
</main>
<script>
const buttons = [...document.querySelectorAll('[data-filter]')];
const rows = [...document.querySelectorAll('details')];
const count = document.querySelector('#result-count');
function filter(selected) {
  for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.filter === selected));
  let visible = 0;
  for (const row of rows) {
    row.hidden = !(selected === 'all' || row.dataset.status === selected || row.dataset.change === selected || (selected === 'intermittent' && row.dataset.intermittent === 'true'));
    if (!row.hidden) visible++;
  }
  count.textContent = visible + ' of ' + rows.length + ' scenarios';
}
for (const button of buttons) button.addEventListener('click', () => filter(button.dataset.filter));
filter('all');
</script>
</html>`;
}
