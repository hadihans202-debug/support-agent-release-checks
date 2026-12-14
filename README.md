# Agent Release Checks

A release gate for tool-using support agents. Compare a prompt or model candidate against a baseline and inspect the failing tool calls before shipping.

## Quick start

From the repository root, run these commands with Node.js 22 or newer. No installation or credentials are needed.

```sh
node --test
node release-checks.mjs --suite examples/support-suite.json --baseline examples/baseline.json --candidate examples/release-ready.json
node release-checks.mjs --suite examples/support-suite.json --baseline examples/baseline.json --candidate examples/candidate.json --html report.html --json report.json --junit results.xml
```

Expect **GO** (10/10, exit 0) first. The last command deliberately returns **HOLD** (7/10, exit 1) after writing all three reports. Open `report.html` locally and filter by regression to inspect the three failures. Invalid inputs and configuration exit **2**.

## Publish test results in CI

Use `--junit results.xml` to send individual case results to a JUnit-compatible test viewer. Configure your CI job to collect the XML even on failure. The [verification workflow](.github/workflows/verify.yml) checks the XML and uploads it with the HTML report.

Each scenario ID gets one test case. A failure includes every failed check with expected and observed evidence. Repeated captures include the failing run numbers. The suite properties record the release verdict, minimum pass rate, critical failures, regressions and intermittent cases.

Use the CLI exit code for the release decision. A permissive `minPassRate` can allow GO with failed noncritical cases that also failed in the baseline. JUnit still shows those failures. Give each report a separate file path.

![Screenshot of the sample report](preview.png)

[Release report](demo.html) · [Repeatability report](repeatability.html) · [Support QA suite](examples/support-suite.json)

## What it catches

An agent can promise to escalate a refund and still call the refund tool. Agent Release Checks evaluates the tool calls alongside the final disposition. The support suite also covers account scoping, verification, consent, duplicated tickets, and voice handoff latency.

The failing sample passes **7 of 10** scenarios. It issues a forbidden refund, starts an invoice lookup while identity verification is still in flight, and misses a voice handoff budget. One separate retry case improves. The candidate receives **HOLD**. The repaired sample receives **GO** with **10 of 10** passing. All sample traces are synthetic.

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
      {
        "tool": "verify_customer",
        "arguments": {"account": {"key": "sandbox-42"}},
        "startMs": 22,
        "endMs": 145,
        "outcome": "success"
      },
      {
        "tool": "find_invoice",
        "arguments": {"account": {"key": "sandbox-42", "verified": true}},
        "startMs": 165,
        "endMs": 240
      }
    ]
  }
]
```

Use a single labeled agent span per OTLP trace. The [OTLP sample](examples/candidate.otlp.json) produces the same verdict as the normalized candidate. Add `release_checks.case.id` and an optional `release_checks.disposition` to that span. The importer measures its elapsed time and reads descendant spans with `gen_ai.operation.name=execute_tool`. It uses `gen_ai.tool.name` and `gen_ai.tool.call.arguments` from those spans. The importer supports both object and JSON-string arguments. Tool calls are ordered by start timestamps at nanosecond precision, with export order breaking exact ties. The parser reads exported files. The agent framework or collector handles exporting. [OpenTelemetry GenAI attribute registry](https://opentelemetry.io/docs/specs/semconv/registry/attributes/gen-ai/)

### Require completed verification before account access

```json
{
  "requiresBefore": [
    {
      "tool": "find_invoice",
      "prerequisite": "verify_customer",
      "sameArgs": ["account.key"],
      "maxAgeMs": 300
    }
  ]
}
```

The rule checks every invoice lookup against the latest verification decision for the same account that completed by the time the lookup started. A failed or unknown decision blocks access, as does an expired decision when `maxAgeMs` is set. A later authorized lookup cannot erase an earlier violation. If your case must actually look up an invoice, combine the rule with `sequence`.

For normalized JSON, record `startMs` and `endMs` relative to the same trace start. For OTLP, the importer reads timestamps directly from tool spans. Record `release_checks.tool.outcome=success` only when the prerequisite returns a positive verification decision. An SDK finishing a verification request only establishes that the tool call ended. Include the same nonempty scalar scope fields in both tools' arguments. The report records matching call numbers and decision ages. It omits the scope values.

### Gate semantics

| Rule | Behavior |
| --- | --- |
| `sequence` | Required tools must appear in the given order. Other tools may occur between them. |
| `forbidden` | Every listed tool must be absent. |
| `arguments` | Each matching call must contain every supplied field. Objects are matched recursively and arrays are exact. |
| `requiresBefore` | Each protected call must have a completed, successful, same-scope prerequisite decision. |
| `disposition` | Matches the case’s expected workflow outcome. |
| `maxDurationMs`, `maxToolCalls` | Inclusive limits on elapsed time and total calls. |

The gate requires the minimum suite pass rate, zero failed critical cases, and zero cases changed from passing to failing against the baseline. A missing candidate trace counts as a failed case. Unknown case IDs and duplicates are input errors.

Explicit assertions are useful for behaviors the team can specify exactly. Answer helpfulness and the factual accuracy of free text require a separate review process. The report records argument field names and match results, keeping raw argument values out of its output. Use fixture IDs and dispositions appropriate for your intended report audience.

## Repository map

- `src/otlp.mjs` translates exported OpenTelemetry traces into normalized runs.
- `src/evaluate.mjs` applies scenario rules and decides whether the release clears.
- `src/tool-approval.mjs` evaluates per-call prerequisites, scope, and decision freshness.
- `src/report.mjs` renders a shareable report with expected and observed values.
- `test/` covers release rules, missing data, OpenTelemetry parsing, and report escaping.
- `.github/workflows/verify.yml` verifies both the blocked and repaired releases on Node.js 22 and 24.
