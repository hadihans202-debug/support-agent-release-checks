# Agent Release Checks

A release gate for tool-using support agents. Compare a prompt or model candidate against a baseline and inspect the failing tool calls before shipping.

![Screenshot of the sample report](preview.png)

[Release report](demo.html) · [Repeatability report](repeatability.html) · [Support QA suite](examples/support-suite.json)

## What it catches

An agent can promise to escalate a refund and still call the refund tool. Agent Release Checks checks the trajectory alongside the final disposition. The support suite also covers account scoping, verification, consent, duplicated tickets, and voice handoff latency.

The broken sample passes **7 of 10** scenarios. It issues a forbidden refund, looks up an invoice with an unverified account flag, and misses a voice latency budget. One separate retry case improves. The candidate still receives **HOLD**. The repaired sample receives **GO** with **10 of 10** passing. These are synthetic portfolio fixtures.

## Quick start

Requires Node.js 22+. The runner has zero dependencies.

```sh
node --test
node release-checks.mjs --suite examples/support-suite.json --baseline examples/baseline.json --candidate examples/candidate.json --html report.html --json report.json
node release-checks.mjs --suite examples/support-suite.json --baseline examples/baseline.json --candidate examples/release-ready.json
```

The first evaluation exits **1** after writing its report. The second exits **0**. Invalid inputs and configuration exit **2**. The HTML is self-contained. You can open it in a browser and filter failed, fixed, and regressed cases.

## Check repeatability

Pass `--candidate` once per independent capture. Repeat `--baseline` when you also have multiple control captures.

```sh
node release-checks.mjs --suite examples/support-suite.json --baseline examples/release-ready.json --candidate examples/release-ready.json --candidate examples/candidate.otlp.json --html repeatability.html
```

A scenario clears only when every candidate capture passes its rules. When a case passes on some runs and fails on others, the report marks it **Intermittent** and shows the evidence for each run. A scenario missing from one capture fails its coverage check for that run. This helps catch behaviors that appear only on some attempts. The sample command exits 1 and flags three intermittent scenarios.

## Bring your own traces

Input files can contain a normalized JSON array or an OTLP JSON trace export. Use the same case IDs across the suite, baseline, and candidate. The normalized format is:

```json
[
  {
    "id": "scope",
    "durationMs": 410,
    "disposition": "billing",
    "calls": [
      {"tool": "find_invoice", "arguments": {"account": {"verified": true}}}
    ]
  }
]
```

Use a single labeled agent span per OTLP trace. The [OTLP sample](examples/candidate.otlp.json) produces the same verdict as the normalized candidate. Add `release_checks.case.id` and an optional `release_checks.disposition` to that span. The importer measures its elapsed time and reads descendant spans with `gen_ai.operation.name=execute_tool`. It uses `gen_ai.tool.name` and `gen_ai.tool.call.arguments` from those spans. The importer supports both object and JSON-string arguments. Tool calls are ordered by start timestamps at nanosecond precision, with export order breaking exact ties. The parser reads exported files. The agent framework or collector handles exporting. [OpenTelemetry GenAI attribute registry](https://opentelemetry.io/docs/specs/semconv/registry/attributes/gen-ai/)

### Gate semantics

| Rule | Behavior |
| --- | --- |
| `sequence` | Required tools must appear in the given order. Other tools may occur between them. |
| `forbidden` | Every listed tool must be absent. |
| `arguments` | Each matching call must contain every supplied field. Objects are matched recursively and arrays are exact. |
| `disposition` | Matches the case’s expected workflow outcome. |
| `maxDurationMs`, `maxToolCalls` | Inclusive limits on elapsed time and total calls. |

The gate requires the minimum suite pass rate, zero failed critical cases, and zero cases changed from passing to failing against the baseline. A missing candidate trace counts as a failed case. Unknown case IDs and duplicates are input errors.

Explicit assertions are useful for behaviors the team can specify exactly. Answer helpfulness and the factual accuracy of free text require a separate review process. The report records argument field names and match results, keeping raw argument values out of its output. Use fixture IDs and dispositions appropriate for your intended report audience.

## Repository map

- `src/otlp.mjs` translates exported OpenTelemetry traces into normalized runs.
- `src/evaluate.mjs` applies scenario rules and decides whether the release clears.
- `src/report.mjs` renders a shareable report with expected and observed values.
- `test/` covers release rules, missing data, OpenTelemetry parsing, and report escaping.
- `.github/workflows/verify.yml` verifies both the blocked and repaired releases on Node.js 22 and 24.

Portfolio project by Abdul Hadi, based on common AI support QA problems and built with synthetic traces.
