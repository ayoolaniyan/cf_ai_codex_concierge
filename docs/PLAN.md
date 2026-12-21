# Plan: Codex Concierge

## Final architecture

```
Browser (React 19 + Vite, useAgent + useAgentChat)
   │  WebSocket /agents/codex-agent/<session>
   ▼
Worker entry  src/server.ts   (routeAgentRequest, static assets via Vite plugin, SPA fallback)
   ▼
CodexAgent  src/agent/codex-agent.ts   (AIChatAgent<Env, CodexState> → SQLite Durable Object)
   ├── state (synced): { customRules, activeRepo, lastAudit, codex, exceptions, history, schedules }
   ├── SQL: audits, findings, exceptions                 src/agent/db.ts
   ├── tools (6): startAudit, getLatestReport, diffWithPrevious,
   │              requestException (needsApproval), addCustomRule, scheduleReaudit
   ├── scheduler: runScheduledAudit (cron daily / 60 s delay for the demo), onExceptionExpired
   └── runWorkflow("AUDIT_WORKFLOW") ──▶ AuditWorkflow  src/workflows/audit.ts
          step.do fetch-repo-meta   GitHub REST, retries 3×, 30 s timeout
          step.do fetch-tree        git/trees/<sha>?recursive=1
          step.do fetch-files       only Rule.requiredFiles(paths), size-capped
          step.do evaluate-rules    pure TS engine + active exceptions + custom rules
          step.do llm-triage        Llama 3.3 → JSON {summary, topFixes[]}, fails soft
          step.do persist           this.agent.saveAuditReport(...) RPC → reportComplete
     onWorkflowProgress → setState(lastAudit.steps) → UI step list with ticks
     onWorkflowComplete → hands the report to the waiting chat turn, or (scheduled runs) persistMessages(report + diff)
```

Pure modules with no Cloudflare imports, unit-tested in Node:
`src/codex/{types,engine,score}.ts`, `src/codex/rules/*.ts`, `src/github/{client,snapshot}.ts`.

## Changes from the brief, and why

| Brief | Change | Why |
|---|---|---|
| `migrations/new_sqlite_classes` *or* `exports` | `exports` | Accepted by the installed wrangler, used by the current quick start. The two forms are mutually exclusive. |
| `npm create cloudflare` scaffold | C3 template files, dependencies installed by hand | C3 rejects underscores in the directory name and crashed in `npm install`. |
| `@cloudflare/vite-plugin` (latest) | pinned to `^1.72` | v2 needs the new `cf` CLI and `cloudflare.config.ts`, which conflicts with the wrangler-based workflow in the brief. |
| esbuild `keepNames` | rolldown `output.keepNames` | Vite 8 uses rolldown. |
| `stepCountIs` | `isStepCount` | Name used in `ai@7`. |
| `@cloudflare/vitest-pool-workers` | `@cloudflare/vitest-plugin` | Current package name. |
| server `onStateUpdate` | `onStateChanged` (server), `onStateUpdate` (client) | Docs. |
| Workflow does "persist" itself | Workflow calls a typed RPC `this.agent.saveAuditReport()` in a durable step, then `step.reportComplete` | SQL lives in the agent DO. Workflows run outside the DO. |
| state field `codex: CustomRule[]` | `customRules: CustomRule[]` | Clearer: the built-in codex stays in code. |
| Pi harness / Lifecycle | not used | `AIChatAgent` covers chat, persistence and tool approval. Pi is experimental. |

Custom rules (story 7) are declarative: `{ id, severity, description, kind: "file-exists", anyOf: string[] }`. The engine turns each one into a `Rule` at evaluation time, so the LLM can only add data, never code.

Exceptions: rows of `(repo, ruleId, reason, expiresAt, status, createdAt)`. The engine receives the active (unexpired, approved) exceptions and marks matching failed findings `waived`. A waived finding doesn't reduce the score but still shows in the report. `requestException` is the only tool with `needsApproval: true`. It runs only after the human clicks Approve.

## Phase 1 engine decisions

- **Additions to the `Rule` interface:** each rule now has a `rationale` (one sentence on why it matters). This is story 2's "why this matters". It's written deterministically in code, and the LLM paraphrases it instead of making up reasons. `RepoSnapshot` gains optional `commitSha` and `truncated`.
- **One commit per snapshot:** metadata → `commits/<branch>` (head SHA) → `git/trees/<sha>?recursive=1` → files at that same SHA. That's always **3 REST API calls** per audit, however big the repo. File contents come from `raw.githubusercontent.com`, which doesn't count against the 60/hour unauthenticated API quota.
- **Bounded fetching:** ≤ 40 files per audit (union of `requiredFiles`), ≤ 100 KB each, 6 at a time. Evidence is capped at 20 items of ≤ 300 chars, which keeps LLM payloads small later.
- **Not-applicable means pass:** `pinned-actions` (no workflows), `lockfile-present` (no root package.json) and `dockerfile-nonroot` (no Dockerfile) pass with a "not applicable" message. The missing CI is already penalized by `ci-present`.
- **Can't verify means fail:** if a workflow or Dockerfile couldn't be read, the rule fails instead of passing silently.
- **Pinning semantics:** `./local` actions are allowed. `docker://` must be pinned by `@sha256:` digest. Actions and reusable workflows need a lowercase 40-hex SHA. Short SHAs, tags and branches fail.
- **Dockerfile semantics:** only the final stage's last `USER` counts. `root`/`0` (with or without a group) fails. Distroless `:nonroot` images without `USER` pass.
- **A crashing rule** becomes a failed finding ("could not be evaluated") instead of aborting the audit.
- **Exceptions:** expired or unparseable ones are ignored. If a rule has several, the longest-lived wins. They're only attached to *failed* findings.
- **Typed GitHub errors:** `GitHubError.kind` is one of invalid-repo, not-found, empty-repo, rate-limited, unauthorized, upstream, request-failed or network. `retryable` is true only for upstream (5xx) and network errors. Phase 3 maps the other kinds to `NonRetryableError`. `hint` holds the user-facing message, including the `GITHUB_TOKEN` tip.
- **Known limitation:** Dependabot *security updates* can be turned on in org/repo settings without a `dependabot.yml`. The rule only sees files, so those repos fail and need an exception.

## Phase 2 agent decisions

- **Server-authoritative state:** `validateStateChange` rejects every client write (checked: a client write returns `cf_agent_state_error`). The UI only reads state.
- **Repo key:** `owner/repo` lowercased. Every SQL row and `activeRepo` uses it.
- **Exceptions:** only *approved* exceptions are stored, because a rejected tool call never executes. Pending and rejected requests stay visible in the chat history (the tool part's state).
- **`ToolHost` interface:** tools depend on an interface, not on the Durable Object, so they're unit-tested with an in-memory fake (`test/agent/fake-host.ts`).
- **Client bundle:** 828 kB (223 kB gzip), mostly `agents` and `ai` client code. Phase 5 decision: left as one chunk (224 kB gzip, a single cached load). Code-splitting is listed as a next step.

## Phase 3 workflow decisions

- **Testable pipeline:** `runAuditPipeline` (`src/workflows/pipeline.ts`) is pure orchestration over a `StepRunner` interface. `AuditWorkflow` only wires in the real `step`, GitHub client, Workers AI and agent RPC. `test/workflow.test.ts` runs the real pipeline with a fake runner that follows Workflows' retry semantics.
- **The chat waits, within a bound:** `startAudit` starts the workflow and awaits an in-memory waiter that `onWorkflowComplete`/`onWorkflowError` resolves (up to 120 s). If nobody is waiting (timeout, or the agent restarted), the result is posted to chat as a deterministic markdown message (`reportMarkdown`). Scheduled audits in Phase 4 use the same path.
- **One audit at a time per agent:** a second request while one is running gets a clear message. Runs older than 10 minutes count as stale.
- **Errors:** an invalid repo is rejected before any workflow starts. 404, rate limit, unauthorized and empty repo come back as values with a hint and mark the failed step red. 5xx and network errors are retried, then reported as "failed after retries". An LLM failure still saves the report, with `triageStatus: "unavailable"`.
- **Progress:** `reportProgress` → `onWorkflowProgress` → `applyProgress` (idempotent, never regresses a finished step) → `setState` → UI step list with ✓ / ◌ / ✗ / –.
- **Verified end to end** with `npm run dev` (Workers AI remote, Workflows local) using a Node driver built on the SDK's `WebSocketChatTransport`: audit (6 live steps, ~7–12 s), fix Q&A, exception + approval, re-audit honoring the waiver (46 → 61), custom rule, and a 404.

## Phase 4 memory decisions

- **Side panel from synced state:** `codex`, `exceptions` (active), `history` (last 10 audits) and `schedules` are derived from SQLite and the scheduler by `refreshPanel()`. That runs on `onStart` and after every change (audit saved, exception added or expired, rule added, schedule changed). The UI never queries; it renders state. Older persisted state is filled from `INITIAL_STATE`.
- **Diff:** `diffFindings` (`src/codex/diff.ts`) is pure and rule-by-rule. It reports new failures, resolved, newly waived, waiver ended (e.g. an expired exception), still failing, and added or removed rules. The LLM gets `diffForModel`; posted messages use `diffMarkdown`.
- **Scheduling:** `scheduleReaudit` → `this.schedule("0 8 * * *", "runScheduledAudit", { repo })` for daily (an existing daily schedule for the repo is replaced, not stacked), `this.schedule(60, …)` for the demo, and "off" cancels all. `runScheduledAudit` reuses `startAuditRun`. With no chat turn waiting, `onWorkflowComplete` posts the deterministic report plus a diff to chat via `persistMessages`.
- **Exception expiry:** the engine and SQL already ignore expired exceptions. In addition, each approved exception schedules `onExceptionExpired` at `expiresAt`, which refreshes the panel and posts a notice to chat. The diff then labels the rule "waiver ended".
- **Tool budget:** exactly 6 tools (enforced by a test).
- **Verified end to end:** audit → diff ("only one audit") → custom rule → exception approved → re-audit (46 → 51) → diff (+5, new `changelog-present` failure, `security-policy` newly waived) → daily schedule → 1-minute schedule. **The scheduled audit fired on its own about 80 s later and posted its report plus diff to the chat.** The panel history updated to `[51, 51, 46]` and the one-shot schedule disappeared.

## Phase 5 quality decisions

- **Two test layers.** 245 fast unit tests on Node: rules, engine, GitHub client with mocked fetch, tools, the pipeline with a fake step runner, triage guardrails, abuse limits. 13 integration tests in the real Workers runtime (`test/integration/`): routing, then agent → real AuditWorkflow engine → RPC persist → SQLite → synced state; exception honored on re-audit; LLM failure degrades to `triageStatus: "unavailable"`; GitHub 404 yields a hint and nothing stored; daily schedules replace instead of stacking; a scheduled audit posts report plus diff to chat; the schedule cap, 7-day schedule expiry and hourly audit limit hold. Only the network steps are mocked, through Workflow step mocks.
- **Dogfooding test.** `test/self-audit.test.ts` runs the real engine over the files git would publish and asserts a score of 100. Unpinning one action makes it fail. So the "scores 100 on its own audit" requirement is enforced in CI, not just checked once.
- **CI** (`.github/workflows/ci.yml`): `permissions: contents: read`, actions pinned to full SHAs with version comments, `persist-credentials: false`, concurrency cancel, then typecheck, lint (`oxlint --deny-warnings`), test (both projects) and build. Dependabot bumps npm (grouped) and actions weekly, ignoring `@cloudflare/vite-plugin` majors (v2 needs a `cloudflare.config.ts` migration) and `@types/node` above 22 (CI runs Node 22).
- **Typecheck covers everything:** worker, app, unit tests, integration tests (vitest-plugin types) and Node files (configs and self-audit, `@types/node`) are separate `tsc -b` projects.

- **Deployed:** https://cf-ai-codex-concierge.omobolaolaniyan.workers.dev, with all 4 bindings live (agent DO with SQLite, workflow, Workers AI, `MODEL_ID`). The full demo script passed against production. The first 1-minute scheduled audit fired and posted to chat, but GitHub answered with a rate-limit error. Unauthenticated GitHub API calls allow 60/hour per IP, and Worker egress IPs are shared, so production needs `wrangler secret put GITHUB_TOKEN`: a fine-grained token with no extra permissions, public repositories read-only, which raises the limit to 5,000/hour. Each audit uses 3 API calls; file contents come from raw.githubusercontent.com.

## Final hardening decisions

- **Abuse limits are per agent instance (one browser session)**, with pure checks in `src/agent/limits.ts` and counts supplied by the agent. At most 10 audits per rolling hour, chat and scheduled together; start times live in an `audit_starts` SQLite table, pruned on write, and the refusal says when a slot frees up. At most 2 scheduled re-audits; a daily request for an already-scheduled repo replaces its schedule instead of counting. Daily schedules carry `expiresAt` (7 days) in their payload, and a one-shot `onScheduleExpired` cancels the cron and says so in chat. `runScheduledAudit` also refuses an expired payload as a backstop.
- **Lint:** `oxlint` pinned to an exact version at least two weeks old, correctness rules as errors, tagged templates allowed (the `sql` template runs queries). It found a conditional `expect` and an impure `Date.now()` in render; the side panel now uses a `useNow` hook that ticks every minute.

## Context-window strategy (Llama 3.3, 24k tokens)

- Raw files never go to the LLM. Triage input is `Finding[]` JSON plus at most 2 KB of excerpts per finding, truncated in code.
- Six tools, each with a one-sentence description and a flat zod schema.
- Chat history is pruned before each call (`pruneMessages` from `ai`). Tool results return compact JSON summaries, not full reports.
- `maxOutputTokens` is set explicitly, because the Workers AI default is 256.

## Phase checklist

0. Research, API notes, scaffold, `wrangler types` ✅
1. Codex engine + GitHub client + snapshot builder + unit tests (Vitest/Node)
2. CodexAgent + SQL + state + 3 tools + inline audit + minimal chat UI with approval
3. AuditWorkflow with retries/timeouts, live progress, error handling
4. diff, exception expiry, custom rules, scheduler, side panel
5. Workers-pool integration tests, CI with SHA-pinned actions, repo hygiene files, deploy
6. README

## Risks

| Risk | Mitigation |
|---|---|
| Llama 3.3 tool calling is flaky (wrong arguments, a tool call printed as text) | Few, simple tools. Explicit system prompt. `MODEL_ID` var for a one-line swap. Also handle obvious intents in code: e.g. a `github.com/owner/repo` URL in the user message gets parsed deterministically and passed as a hint. |
| GitHub unauthenticated rate limit (60/h) | Fetch only the files the rules need (≈10 requests per audit). Optional `GITHUB_TOKEN` secret. Clear 403/429 message with a hint. |
| Large repos: the tree API truncates beyond ~100k entries | Mark the snapshot `truncated` and say so in the report. Rules only need well-known paths. |
| Workflow callbacks need a name-addressed agent | Always reach the agent through `routeAgentRequest` / `getAgentByName`. |
| `reportProgress` repeats on retry | UI progress is keyed by step id (idempotent). |
| SDK churn (agents 0.36, ai 7, vite-plugin 1 vs 2) | Versions pinned in the lockfile. API_NOTES records every assumption with its source. |
| `wrangler dev` needs remote Workers AI | Requires `wrangler login`. Documented in the README. |
| Scheduled audit result has to show up in chat | `saveMessages` from the schedule callback / `onWorkflowComplete`. |
