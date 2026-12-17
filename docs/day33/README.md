# Day 33 · Monitoring and AI-assisted troubleshooting

**Owner decision · APPROVED WITH KNOWN LIMITATIONS · 16 December 2026**

The owner accepted the implementation, remediation and existing interface
for version `0.0.1` on `feature/day-33-monitoring`, based on `develop` at
`27e55ac`. All 16 findings were resolved. Independent Standards Review,
Spec Review and native QA passed. The [administrator report](monitoring.html)
is available under Reports → Day 33. Production requires separate approval.

## Architecture and flow

```mermaid
flowchart LR
    A[Paired desktop ADMIN] --> UI[Monitoring and Reports]
    UI --> API[Monitoring routes]
    API --> R[Read-only SQLite worker]
    R --> H[Existing receipts and journals]
    R --> C[Safe events, totals and correlation]
    API --> C
    C -->|Detail or analysis only| P[Prometheus]
    P -->|15 s private scrape| K[Backend collector]
    K --> L[Linux cgroup, proc, data filesystem and readiness]
    R -->|60 s export| S[Sanitized SQLite snapshot]
    K -->|Fresh rolling totals| S
    G[Grafana] --> S
    G --> P
    C --> T[Scoped get_monitoring_stats]
    M[Manager Chat] --> T
    API -->|Explicit Analyze| M
    M --> V[Validate finding keys and render facts]
    V --> UI
    API -->|Incident status and validated reports| D[(SQLite monitoring_incidents)]
```

The application owns accounting and events. Prometheus owns sampled history.
Grafana reads both sources. Neither integration participates in a normal
request. A failed scrape, export or dashboard cannot block application
startup. A failed export retains the last good snapshot. Verify freshness.

- The worker reads one transaction with no inherited environment, at most
  two concurrent workers, 128 MiB old-generation limit each and eight-second
  deadline. Scans take up to 10,000 rows per source and inspect the latest
  500 Playground runs. When a scan truncates, indexed lookups recover up
  to 32 sibling attempts per receipt operation and exact server receipts
  by primary key. These extra reads carry the same worker bounds.
  Missing sources, truncated scans, undated attempts
  and conflicting outcomes can make counts partial. Runtime events use a
  volatile ring of 128 listener, API, storage and export observations.
- Server-side projections allow only fixed messages, categories, operations,
  numeric measurements, known providers and public catalog models. Other
  model IDs and event, request and correlation references are pseudonyms.
  A 12-hex reference is a lookup hint with possible collisions. No headers,
  credentials, raw provider text, payload fragments, tool arguments, prompts,
  messages, personal identifiers or raw session IDs belong in diagnostics.
  Existing source retention is unchanged. Startup creates the additive
  monitoring_incidents table in the application database. It requires no
  change to telemetry sources. The previous application can ignore this
  table on rollback. Keep the application volume to preserve results.
- Session, run, provider and operation identity match the final journal
  attempt. Earlier server retries retain their attempt identity and response
  status. Older server retries require a unique finish within the journal
  interval and shared initial meter start. Ambiguous legacy attempts can
  remain unmatched and inflate partial totals. Extraction receipts join only
  by exact journal identity. Standalone detector receipts stay separate.
  The projection reconciles bounded sources before applying dispatch-time
  bounds. A matched request and retry use the journal attempt reference.
  The old receipt-derived identifier and original timestamp are consulted
  only for a unique match. Existing completed rows are never rewritten or
  deleted. If both keys exist, the canonical report wins. When the journal
  or receipts are incomplete, a saved canonical result remains readable.
  An uncertain legacy match blocks new inference for that provider error.
  Cancellation wins over a failed transport callback. A failed
  parse after successful transport still counts as a failed request.
- Only verified server operations can claim backend context. Client history
  and Playground rows without matching evidence have no service attribution.
  A journal retry inherits actual dispatch timing. Historical fields that
  were never recorded remain unavailable. Provider model groups show the
  largest 20 by count. Reliability totals cover all models per provider.

## Administrator API

Use the normal paired ADMIN session and same-origin desktop UI. Send
`X-Day18-UI: monitoring`. POST requires matching Origin, JSON content type
and `{}`. Responses are private, no-store JSON. All endpoints accept
`period=1h|24h|7d|30d`, default 24h, inclusive start-time bounds in UTC
Unix milliseconds. The table shows local time and details show UTC.

| Path under `/api/monitoring/` | Inputs and response |
| --- | --- |
| GET `metrics` | Deterministic totals, receipt coverage, provider/model breakdown, rankings, partial flag and upper time bound. |
| GET `logs` | Filters below, `offset` 0–110000 and `limit` 1–100, default 25. Returns entries, total matches, asOf, partial and hasMore. Each entry includes a trusted grafana URL or null and analysisStatus (null, analyzing, failed or completed). Newest first, then event ID. |
| GET `detail` | Required `eventId` of 12 lowercase hex digits. Returns the selected event, up to 24 nearest same-request or same-correlation events, truncation, partial, infrastructure and the saved analysis when present. |
| POST `analyze` | `scope=system` by default for the whole fresh period. `scope=filtered` applies all log filters across pages without pagination. `scope=error` requires one error or critical eventId and includes its related context. Returns scope, matched count, partial state, findings and nine report sections. |

Log filters are `level` (debug, info, warning, error, critical), `component`
(backend, provider, manager, worker, validator, scheduler, mcp, database,
infrastructure, routing, tool), `reference` (1–12 lowercase hex substring)
and `search` (1–80 non-control characters, case-insensitive substring
of projected fields). Apply text filters before Analyze Filtered.
Logs, detail and non-system analyses accept `asOf` up to one hour old.
It pins the window, though backfill or updated receipts may change results.
See [contracts](../../shared/monitoring.ts). Never enter secrets in a search.

Invalid or duplicate inputs return 400. Unpaired or unauthorized callers
receive 401 or 403. Missing or ineligible events return 404, wrong methods
405, exhausted token reservations 422, concurrent analyses 429, and
unavailable reads or unsupported model responses 503. Infrastructure
failure alone produces a context state while application data stays usable.

## Measurement rules

| Measure | Definition |
| --- | --- |
| Requests and errors | Latest metering checkpoint per history table, session and meter ID, plus unmatched durable provider attempts and dated Playground expert and evaluator attempts. Failed and timed-out statuses count as errors. Incomplete or unsettled work is a warning. |
| Local and cloud | Ollama is local. Other active providers are cloud. Unrecognized providers count as unknown. A recorded route takes precedence over the original expert selection. |
| Input and output | Actual token fields summed separately. Coverage counts usable receipts for each. No input estimate is substituted. |
| Cost | Reported and estimated USD are separate sums using existing routing money units. A provider receipt takes precedence over an estimate. Routed attempts use recorded cost. Other Playground attempts use actual models, both token counts, cache buckets and the incomplete-billing flag. Ollama has zero marginal API charge, separate from provider receipts and local operating costs. |
| Average and p95 | Arithmetic mean and nearest rank at ceil(0.95 × timed count) using nonnegative elapsed milliseconds. No timing is inferred from missing endpoints. |
| Retries and tools | A durable attempt with ordinal greater than one counts as a retry. Tool counts include each durable attempt. Older call/result pairs are deduplicated per run and tool execution when there are no journaled tool attempts for that run. Skipped calls are excluded. |
| Rankings | Up to five known costs and five known durations, descending, with reference and timestamp. A known zero is valid. Empty rankings and null values indicate unavailable measurements. |
| Activity | Event totals include transitions, retry and fallback markers. Error events include critical runs. Agent runs come from the durable execution journal. Hybrid fallbacks require recorded subsequent dispatches. These event totals differ from provider requests. |


The API supplies receipt source count, journal and Playground availability in
`sources`. No readable request source means null request counts. A missing
Playground source means null fallbacks. Counts from readable sources remain
observable with partial coverage. Total loss of all data sources returns 503.
`billing` is complete, partial or unavailable. Exports flag partial billing
and preserve SQL NULL. Planned or interrupted Playground checkpoints without
dispatch evidence are separate warnings. They supply no requests, costs,
fallbacks or timing. New Playground preflight failures carry an explicit
dispatch marker. Older rows without a marker may be indistinguishable
from genuine failures. An observed zero-duration completion counts.
Native Ollama diagnostic receipts preserve the upstream HTTP status separately
from application response codes. Transport failures can lack an HTTP status.

## Infrastructure context

The optional collector on `backend:9108/metrics` uses the backend's own
[Linux cgroup v2](https://docs.kernel.org/admin-guide/cgroup-v2.html)
when `/proc/self/cgroup` is `0::/`. No privileged container, host mount,
Docker socket or host PID access is needed. Linux kernel measurements
on Docker Desktop describe the Linux VM, including on Apple Silicon.
Native macOS and unrelated containers are outside this collector.

| Signal | Calculation and limitations |
| --- | --- |
| CPU | Average CPU seconds per second in cores. The available ceiling is the smaller of the effective CPU set and a finite cgroup v2 quota divided by its period. An unlimited quota uses the measured CPU set. This is scheduling capacity, not dedicated CPU time. |
| Memory | Peak memory.current versus a finite memory.max. No Docker VM or host memory fallback. |
| Storage | Peak bytes used on the filesystem backing /app/data and total bytes from statfs. This includes other files on that filesystem. It is not application folder size or native Mac disk usage. |
| Readiness and coverage | Successful readiness probes divided by observed readiness samples. Coverage divides observed samples by expected 15-second intervals when the window is an exact multiple. Scrape observations include unsuccessful scrapes. Success is reported separately. |
| Restarts and OOM | Observed changes in backend process start time and the difference between the last and first memory.events oom_kill counters. Fewer than two samples, a counter decrease or truncated history cannot give an exact OOM count. Missing scrapes may hide events. Incident diagnostics use observed counter differences. Period aggregates and Grafana use the separate PromQL increase estimate, which can be fractional. |
| Throughput | Mean Prometheus rate for backend cgroup disk I/O and shared frontend/backend non-loopback network counters. Binary units per second. Chart points use byte deltas over elapsed scrape times. Blank spans indicate missing measurements or resets. |
| Application history | The collector reads rolling 24-hour counts, p95 and partial flag only from an export under two minutes old. These gauges overlap in time. Never sum them as interval counts. |

Only stable positive capacities present for all successful scrapes in the
window supply a utilization denominator. Otherwise the UI shows “Limit
unavailable” without a ring or percentage. Capacity and readiness rings use the
theme primary color without warning thresholds. Hover over a measured
point or focus a throughput chart and use the arrow keys to inspect the
UTC timestamp and rate. Chart minima and maxima refer to the plotted
intervals. Event details initially show all fields. “Hide unavailable fields”
also hides fields that do not apply, preserving measured zeros. Kernel panels in Grafana
refer to the Linux VM on Docker Desktop, not the native macOS host.

The administrator detail response adds `infrastructure.expectedSamples`
and `infrastructure.history` with `from`, `oomKills` and `series` keyed by
`readBps`, `writeBps`, `receivedBps` and `sentBps`. Each point is a UTC
millisecond timestamp and a measured rate in bytes per second. A second
fixed instant query requests the five counter histories on expansion or incident
analysis. The history includes observed counts per series and a completeness
flag. Missing, sparse, truncated or reset histories make the result partial.
The window is capped to the final 30 minutes for charts. Rates spanning
more than 1.5 scrape intervals are omitted. Aggregate values retain the
full selected window. A failed history query does not discard aggregates.
No chart samples are sent to the Manager. Normal application traffic
does not trigger either query.

The adapter sends a fixed historical instant query to `http://prometheus:9090`.
No request labels, administrator PromQL or user-controlled destination are
accepted. The interval spans request start through known finish (otherwise
start), padded on both sides by `MONITORING_WINDOW_SECONDS` (15–300,
default 60). Filtered context spans matching backend operations. System
context covers the entire period. Query bounds include 31 days, 32 results,
64 KiB, two seconds for Prometheus and three seconds for HTTP, three
concurrent calls and 32 cached windows for ten seconds. Negative, invalid,
mistimed, duplicated or wrong-service measurements cannot supply evidence.

**Disabled** means collection was switched off. **Unavailable** includes
an unmatched service, failure or no scrape observations. **Partial** covers
incomplete signals or time, including very recent events. **Available**
requires all signals, successful scrapes, a closed window and adequate
15-second coverage. Zero is distinct from missing. Open in Grafana uses
the same UTC millisecond bounds and backend service. The Grafana icon
in each row works without expansion or a Prometheus fetch. Events without a
verified backend use the application dashboard without a service filter. Only an operator-set
canonical HTTPS origin or HTTP loopback origin can produce the link.
Leave credentials and paths out of the origin. Opening a dashboard is
independent of API data retrieval.

## Saved incident analyses

Select a row or use Enter or Space to toggle details. The sparkle action
on ERROR and CRITICAL rows starts analysis and opens the report above the
metadata. A check indicates completion. Reopening uses the authorized detail
read. Both list and detail remain limited to events visible in the requested
period. Earlier transient reports cannot be recovered.

The application stores the event ID and source timestamp, execution status,
completion time, provider, safe model identifier, evidence coverage and
validated report. The report contains only server-rendered diagnostic
fields. Raw model replies are discarded. The error POST returns the report
with eventId, analyzedAt (UTC milliseconds), provider, model, coverage
(complete or partial) and status (completed). A saved report describes
the original evidence window even if new samples arrive later.

Only one request can claim an event. The owner renews its two-minute claim
every 40 seconds. Failed attempts can be retried. An interrupted owner can
be retried after expiry. A repeat POST for a completed event checks access,
eligibility and event identity before reusing the stored report. System
and filtered analyses remain transient. Reports remain in the local
application volume and are excluded from Grafana exports. No automatic
purge is configured. A report is only shown while its source event remains
available. Volatile runtime events leave the log when the process exits.

## Diagnostic policy

The [Deep Error Analysis skill](../../.agents/skills/deep-error-analysis/SKILL.md)
has a [runtime implementation](../../backend/deep-error-analysis.mjs).
The existing Manager Agent uses the active Manager Chat assignment and
its configured transport. A local assignment stays local. There is no
automatic provider fallback. Use a tool-capable model. Analysis is explicit
and may incur costs. Access and assignment are rechecked during dispatch.
One analysis may run at a time, with two model calls, a total reservation
of 8,192 tokens via ExperimentBudget and at most 512 reply tokens per call.
Only a verified local Ollama model advertising mandatory Thinking may use
up to 1,536 per reply, including reasoning. A smaller configured or model
limit always wins. Optional Thinking and cloud models retain the 512 cap. Transient analysis creates no chat history.

The isolated registry exposes only `get_monitoring_stats({})` once,
bound to the authorized API projection. No commands, writes, raw queries,
remediation or additional tools are available. Model input contains totals,
provider reliability, numeric context and for incidents only the safe event
and up to six nearby projected events. It excludes model names, references,
search text and log prose. Treat all observations as untrusted data.
The model prioritizes up to three server-supported keys. Unsupported keys,
omitted required evidence or additional tool calls fail closed. The server
renders the summary, facts, probable cause, evidence, alternatives,
confidence, actions, verification and missing data.

A peak at or above 90% requires consistent peak bytes and ratio, a stable
finite limit and readings at every successful scrape. Incident attribution
also requires a closed, matching window with adequate successful coverage.
High utilization by itself does not establish pressure. OOM counter evidence needs
at least two observations. Only an overlapping backend incident with
adequate coverage permits a possible contributor hypothesis. Aggregate
load and isolated peaks cannot establish cause. Check memory limits,
concurrency and growth independently. No automatic corrective action occurs.

## Ollama connection and administrator workflow

Use the **existing Mac mini through Tailscale**. The owner confirmed direct
HTTP with private network authentication and no proxy. Keep the address
outside version control. Do not publish an Ollama port or add a listener. No model
pull, Ollama installation, service restart or Tailscale policy change is
required. Confirm private network reachability from the staging containers.

The registry has one native `ollama` identity shared by the existing
application, chat, worker, embedding and Manager paths. The first save
creates a persistent connection under that identity. Subsequent saves edit
the same connection. The backend uses the saved SQLite URL first, provided
it is still approved. Without a saved row, `OLLAMA_BASE_URL` supplies the
initial URL. If unset, the connection starts unconfigured and sends no
requests. `OLLAMA_ALLOWED_ORIGINS` is a comma-separated operator list of
additional approved private origins. Both Compose files pass these settings
only to the backend. Use a host reachable from the backend container.
Container loopback points to the container itself. On Docker Desktop use
the host gateway name for a host service, or use the approved private
network address for a remote service.

Recreate the backend after changing its environment. Switching between
approved origins in Providers requires no restart or rebuild. Removing a
saved origin from both settings disables that connection on the next
backend start without silently redirecting requests to another server.

1. In **Providers**, select **Add Ollama connection** or open the existing
   connection settings. Set the display name, approved base URL, authentication,
   timeout (1–300 seconds per upstream call) and enabled status. Provider
   type is fixed to Ollama for this native slot. Shorter caller deadlines
   still apply. Existing assignments are preserved.
2. Select private network authentication for Tailscale-only access. Use
   Bearer only if the approved endpoint is an HTTPS proxy that requires it.
   Enter any required credential privately in the application. Never put one
   in the origin, logs, command line or screenshots. A credential is specific
   to its saved origin and is stored using the existing server credential
   store. The Docker store relies on private volume and file permissions.
   **Forget all cloud keys** affects cloud providers. **Remove proxy credential**
   followed by Save disables this connection and removes its separate credential.
3. **Test connection** requests the installed catalog and model metadata
   with a 30-second upper bound. It sends no inference and changes no settings.
   Save can verify and store the URL without selecting a preferred model.
   A changed URL clears the draft model and proxy credential. No model
   is chosen automatically. Select an installed Tools model separately
   for Manager use. Save verifies enabled connections and any selected
   model before replacing the previous configuration, clears stale catalog
   state and cancels superseded local operations. A failed probe leaves
   the prior connection intact. Standard discovery can still make embedding
   dimension probes. Disabling works offline without testing the connection.
4. In **AI Configuration → Manager Chat**, choose Ollama. A compatible
   preferred model is preselected when switching providers. If already on
   Ollama, explicitly select the desired model. Review and apply the
   assignment. Test a short synthetic chat, then run the three diagnostic
   scopes. Verify that no cloud provider was contacted. A pending analysis
   fails closed on connection revision changes. Editing can affect existing
   users of this slot and must be scoped to the disposable environment.
5. To roll back, restore the prior approved settings and assignments, or
   disable the connection and remove its proxy credential. The SQLite
   `ollama_connection` row is additive. An older build ignores it and uses
   its original environment configuration. Do not delete application data.

### Connection API

The existing paired ADMIN gate also covers `/api/providers/ollama`.
The UI sends `X-Day18-UI: ollama`, a matching origin and JSON for mutations.
GET `/config` returns type, name, baseUrl, preferred model, authentication,
hasCredential, timeoutMs, enabled and revision. PUT `/config` accepts these
settings except hasCredential plus an optional write-only key for an
HTTPS proxy. POST `/test` accepts the same draft and returns local model
IDs and tool support. Initial revision is 0. A stale save returns 409.
Invalid or unapproved inputs return 400, unsupported models 422, and
network or storage failures a sanitized 503. Authentication failures
identify upstream 401 or 403 without forwarding the response body.
The fixed native request route, redirect rejection and local model
eligibility checks stay in place. A disabled provider cannot dispatch.

## Isolated staging verification and rollback

Use an authorized test host with Docker Compose v2. Clone the feature
branch separately and compare its commit SHA with the delivery report.
The older handoff patches predate the approved implementation. Use the
delivered commit for reproduction. The local acceptance record preserves
the pre-approval checksums and the delivery manifest separately.
Keep the `tests/admin-server.d.mts` exception in `.dockerignore` and
compare the packaged monitoring HTML with its source.

```sh
git clone --single-branch --branch feature/day-33-monitoring https://github.com/Lexsv/general-project.git gp-day33-staging
cd gp-day33-staging
git rev-parse HEAD
git status --short --branch
cat VERSION
```

Choose a new project name and unused loopback ports. Use a clean staging
shell. Set `GRAFANA_ADMIN_FILE` to an existing operator-managed nonempty
password file outside the repository, readable by Grafana. The example
path below is a placeholder. Its contents are never shell arguments. The
initial admin password applies only on first provisioning. Keep anonymous
access and sign-up off. Set the non-secret OLLAMA_BASE_URL to the owner-confirmed Mac mini
origin in this staging shell. Do not rely on Docker's default host alias.

```sh
: "${OLLAMA_BASE_URL:?Set the approved Mac mini Tailscale origin first}"
export OLLAMA_BASE_URL
export DAY18_PORT=18085 GRAFANA_PORT=33033
export MONITORING_GRAFANA_ORIGIN=http://127.0.0.1:33033
export GRAFANA_ADMIN_FILE=/absolute/operator/path/day33-grafana-admin
export MONITORING_PROMETHEUS=1 MONITORING_WINDOW_SECONDS=60
export DAY33_PROJECT="gp-day33-$(date -u +%Y%m%d%H%M%S)"
day33_compose() {
  docker compose --env-file /dev/null -p "$DAY33_PROJECT" -f docker-compose.yml -f compose.monitoring.yml "$@"
}
day33_compose config -q
day33_compose up -d --build
day33_compose ps
curl --fail --silent --show-error http://127.0.0.1:18085/api/health
curl --fail --silent --show-error http://127.0.0.1:33033/api/health
day33_compose exec -T prometheus promtool check config /etc/prometheus/prometheus.yml
```

For the original local handoff only, an ignored override
`work/day33/mac-mini.compose.yml` contains the confirmed private origin.
To use it instead of exporting OLLAMA_BASE_URL, omit the origin check
and export above, and append `-f work/day33/mac-mini.compose.yml` after
`-f compose.monitoring.yml` in the function. The override is excluded from
the patch and build context. On other hosts set OLLAMA_BASE_URL privately.

The overlay enables `GRAFANA_EXPORT=1` and `MONITORING_PROMETHEUS=1`.
Without it the application needs neither service. Setting the latter to
`0` disables the collector and API reader. The backend has no startup
dependency on monitoring. For a disposable limit-ratio test only, a separate
Compose override may specify `services.backend.mem_limit` above the
measured normal working set. The default stack imposes no new application
limit. Never create memory pressure or intentionally kill a process.

[Prometheus](https://prometheus.io/download/) v3.13.7 stores data in
`prometheus-data` with 30-day and 512 MB retention limits, whichever
expires first. Allow [additional disk space](https://prometheus.io/docs/prometheus/latest/storage/)
for the WAL and active head. No Prometheus or collector ports are published.
[Grafana](https://grafana.com/grafana/download) 13.4.0 uses `grafana-data`
and [synchronously installs](https://grafana.com/docs/grafana/latest/setup-grafana/configure-grafana/#preinstall_sync)
[frser-sqlite-datasource](https://grafana.com/grafana/plugins/frser-sqlite-datasource/)
4.1.3 on first use, requiring catalog access. The `monitoring-snapshot`
volume is mounted read-only in Grafana with SQL attachments disabled.
It contains a replaceable 24-hour summary and 100 safe events. Monitoring
container log rotation is two 5 MB files per service. The application data
volume is separate. The default Grafana loopback port and link use 3033.
Override both port and origin together as above.

### Live acceptance

1. For a remote test host use a private SSH tunnel from the workstation,
   `ssh -N -L 18085:127.0.0.1:18085 -L 33033:127.0.0.1:33033 operator@staging-host`.
   Use a fresh browser profile. Follow the [pairing guide](../mobile-access.md)
   privately with `day33_compose exec backend node backend/access.mjs ADMIN`
   and open `http://localhost:18085/`. Never record the pairing session.
   Check Reports → Day 33 opens this report and Back to Reports works.
2. After at least four minutes, verify historical metrics from the packaged
   adapter. Require multiple samples, scrape and readiness equal to 1,
   and real CPU or memory measurements. Record missing metrics explicitly.

```sh
day33_compose exec -T backend node --input-type=module <<'JS'
import { infrastructureReader } from "./backend/monitoring-infrastructure.mjs";
const end = Date.now() - 90000;
const context = await infrastructureReader({enabled:true})({
  start: end - 60000, end, service: "backend"
});
const v = context.values;
console.log(context.state, context.from, context.to, v);
if (!(v.samples >= 2 && v.scrape === 1 && v.health === 1 &&
     (v.memoryBytes != null || v.cpuCores != null))) process.exitCode = 1;
JS
```

3. Sign in privately at `http://127.0.0.1:33033/`. Confirm both provisioned
   sources. In Explore select Runtime metrics and verify
   `up{job="day33",service="backend"}` and `gp_memory_bytes{service="backend"}`.
   Verify actual samples in `/d/gp-runtime/runtime` and compare
   `/d/gp-day33/monitoring` with the 24-hour Metrics totals and update time.
4. Exercise a bounded, disposable test failure through an approved test
   provider or MCP fixture. Never change production routing. Wait through
   the trailing sampling window. Expand the corresponding backend event,
   compare related IDs, UTC bounds, health and memory with Grafana. Check
   Open in Grafana selects the same service, from and to. Use synthetic
   Node fixtures below for elevated memory and OOM. Live observations must
   remain separate. No memory hypothesis is expected without evidence.
5. Follow the Ollama workflow above. Restart only the disposable backend
   and frontend together with `day33_compose restart backend frontend` and
   verify the settings persist. With an already authorized, tool-capable
   Manager Chat configuration and budget, request Analyze Error, Analyze
   Filtered across pages and Analyze System. Use only the authorized local
   assignment for this rehearsal. Never force a fallback. Confirm scoped
   counts, missing data and nine sections. Confirm
   unauthorized roles cannot read or analyze. Capture only sanitized views.
6. On this disposable project only, run `day33_compose stop grafana`.
   Verify application health and fresh backend context after ten seconds.
   Run `day33_compose start grafana`, then `day33_compose stop prometheus`.
   After cache expiry check unavailable context while logs, metrics and
   supported analysis still work. Run `day33_compose start prometheus` and
   check earlier history survives. Verify application health again.
7. Roll back the test by running `day33_compose stop` in this shell.
   It stops only this project and retains its data. No existing stack needs
   modification. For a later application-only run use the base Compose file
   in a fresh project on free ports. No manual migration or production action is
   part of this procedure.

## Verification · 16 December 2026

The earlier sandbox-only checks and the later Docker rehearsal covered
different snapshots. Earlier EPERM failures do not describe this host.
The original reviewer selected 170 Node and 434 Vitest cases. Of these,
137 and 432 passed, 32 and 2 failed, and one native HTTP case skipped.
Two nested AI Configuration cases were never registered when their parent
could not listen. A socket-capable baseline ran those two and the additional
seven tests in `web/theme.test.ts`, yielding 172 + 441 = 613 passes.
The 53 backend substitute checks plus two role and two frontend reruns
overlap the direct tests. No substitute contributes to the totals here.
The stabilization suite adds 18 Node tests in the monitoring file, two
Playground tests in the Ollama file and one Monitoring UI case. The final
native run executed all 190 Node and 444 Vitest tests (634). Both additional
pricing files passed 14 tests, for 648 passes, zero failures or skips in
54 files. Earlier runs and independent reruns overlap these figures.
The raw 512-token trial reached the read-only tool but exhausted the reply
allowance on the installed Thinking model. The owner authorized the narrow
local allowance described above. The local handoff records live results
separately from the synthetic regression evidence.

The isolated Docker trial used the packaged HTTP API, a disposable SQLite
file, controlled transport failures, live Prometheus data and real local
Ollama inference with qwen3:4b. All three modes returned validated 200
reports. Filtered succeeded in the combined trial. System and Error hit the
1,536-token limit first and succeeded on separate manual runs. No automatic
retry or cloud fallback occurred. The Error response was identical after
reopening the database and changing from one hour to 24 hours, with zero
additional inference calls. Its eight real memory observations agreed with
the API peak of 594,374,656 bytes. Coverage was partial without a finite
limit. No cause was inferred from timing. The authorized configuration
change during a separate simulated telemetry outage stopped analysis
before dispatch. The application recovered real measurements after cache
expiry.

### Accepted limitations

- Qwen3 4B can exhaust its reply budget while reasoning. Analyze Filtered
  succeeded in the combined trial. Analyze System and Analyze Error each
  needed a separate successful manual recheck. Incomplete replies fail
  validation. The configured caps, two-call limit and routing rules remain
  in effect.
- The `pnpm typecheck` wrapper stalled during dependency-policy verification.
  The direct TypeScript compiler and Docker build checks both passed.
- Without a verified memory limit, the dashboard shows absolute usage
  and “Limit unavailable”. It omits the utilization ring and percentage.

### Exact test inventory and commands

Use Bash with the repository Node version and locked dependencies. Run
from the repository root with native loopback permitted.

```sh
node --test --test-concurrency=1 tests/monitoring.node-test.mjs backend/turn-usage.node-test.mjs backend/week4-tool-routing.node-test.mjs backend/worker-repository.node-test.mjs backend/worker-transition-repository.node-test.mjs backend/ai-configuration.node-test.mjs backend/week4-execution.node-test.mjs backend/ollama-provider.node-test.mjs backend/ollama-execution.node-test.mjs backend/file-credential-store.node-test.mjs tests/mobile-access.node-test.mjs
./node_modules/.bin/vitest run web/{monitoring-page,day-six-ui,routing-settings,week2-agent-tool-lab,report-performance,comparison-report,worker-ui,execution-parameters,providers,ollama,provider-model-options,local-provider-pricing}.test.tsx web/{experiment-budget,experiment-routing,manager-agent,manager-llm-adapter,server-manager-adapter,tool-runtime,provider-routing,manager-personalization,manager-turn-ids,knowledge-llm-usage,worker-state-machine-v2,token-meter,worker-state-machine,worker-event-replay-v2,worker-event-replay,week3-manager-integration,token-meter-history,catalog-startup,provider-core,provider-endpoints,provider-generation,provider-isolation,provider-neutral-models,provider-receipts,provider-stream,provider-template-state,provider-validation,server-provider-transport,theme}.test.ts --maxWorkers=2
./node_modules/.bin/vitest run web/{request-cost,token-billing}.test.ts --maxWorkers=2
./node_modules/.bin/tsc --noEmit
./node_modules/.bin/vite build
node infrastructure/build-backend.mjs
swiftc -typecheck backend/keychain.swift -module-cache-path work/day33/swift-cache
cmp docs/day33/monitoring.html dist/web/assets/monitoring-*.html
git diff --check
```

The owner authorized the feature commit and push. Integration, release
and production deployment remain separate decisions.

## Change inventory

| Area | Files relative to the repository root |
| --- | --- |
| Application | `backend/{sessions,experiment-validation,execution-service,turn-usage,monitoring,monitoring-reader,monitoring-routes,monitoring-context,monitoring-incidents,execution-stream}.mjs`, `shared/{monitoring,models,experiment-contract,experiment-routing,token-meter,manager-llm-adapter,experiment-budget,normalized-failure,ollama-adapter}.ts` |
| Diagnostics | `.agents/skills/deep-error-analysis/SKILL.md`, `backend/{monitoring-analysis,deep-error-analysis}.mjs` |
| Infrastructure | `.dockerignore`, `backend/{monitoring-infrastructure,monitoring-export,monitoring-collector}.mjs`, `compose.monitoring.yml`, `infrastructure/{Dockerfile,backend.mjs,prometheus/prometheus.yml}`, `infrastructure/grafana/dashboards/{monitoring,runtime}.json`, `infrastructure/grafana/provisioning/{dashboards,datasources}/monitoring.yml` |
| Interface and report | `vite.config.ts`, `web/engine.ts`, `web/{main,routed-result,monitoring-page,monitoring-details,monitoring-infrastructure,monitoring-grafana-icon,monitoring-trend,reports-page}.tsx`, `docs/day33/{README.md,monitoring.html}` |
| Provider connection | `backend/{ollama-connection,ollama-provider,invariant-provider,credentials,file-credential-store}.mjs`, `backend/keychain.swift`, `shared/{provider-registry,ollama-protocol}.ts`, `web/{providers,ollama-connection,ai-configuration-page,providers.test}.tsx`, `docker-compose.yml` |
| Regression tests | `backend/{turn-usage,ollama-provider}.node-test.mjs`, `tests/monitoring.node-test.mjs`, `web/{day-six-ui,monitoring-page,ollama}.test.tsx` |
