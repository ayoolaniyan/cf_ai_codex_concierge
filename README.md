# Codex Concierge

**A chat agent that audits a public GitHub repository against your engineering codex, explains every finding, writes the exact fix, and handles exceptions only after a human approves them.**

Every platform team has a codex: unwritten rules like "pin your actions", "have a CODEOWNERS", "don't run containers as root". Checking them by hand doesn't scale, and asking an LLM to judge them gives answers you can't trust. Codex Concierge splits the job:

> **The rules decide; the LLM explains.**

Ten built-in rules are deterministic TypeScript, so a repo gets the same score every time. Llama 3.3 on Workers AI only triages, explains and writes fixes. Guardrails mean it can't invent findings or cite rules that passed.

**Live demo:** https://cf-ai-codex-concierge.omobolaolaniyan.workers.dev

Built on Cloudflare with the Agents SDK (a Durable Object with SQLite memory), Workflows, Workers AI and a React chat UI served from the same Worker.

---

## Try it: the demo script

Open the live demo, or run it locally, and type these in order. The suggestion chips cover most of them.

| # | You type | What happens |
|---|---|---|
| 1 | `Audit github.com/cloudflare/agents` | A durable **AuditWorkflow** runs. Its six steps tick live in the UI: fetch metadata → fetch file tree → fetch files → run rules → LLM triage → save report. |
| 2 | *(automatic)* | A summary: score out of 100, failures grouped by severity, the top 3 fixes and why each matters. |
| 3 | `How do I fix CODEOWNERS?` | The agent loads the stored finding and answers with the **exact file content** and path. |
| 4 | `Request an exception for pinned-actions. We vendor our actions.` | The tool call pauses with **Approve / Reject** buttons. Once approved, the exception is stored with a reason and an expiry (90 days by default), shows in the side panel, and waives the rule on the next audit. |
| 5 | `Add a rule: every repo must have a CHANGELOG.md` | Stored as a **custom rule** in agent state and applied from the next audit. Built-in rules stay in code. |
| 6 | `Re-audit github.com/cloudflare/agents`, then `What changed since the last audit?` | A diff against the previous report in SQLite: score delta, new failures, resolved rules, newly waived rules, waivers that ended. |
| 7 | `Re-audit this every day` | Scheduled with the Agent scheduler (daily at 08:00 UTC). Results are posted into the chat with a diff. For a quick demo, try `Re-audit in 1 minute`; `Stop the scheduled re-audits` cancels them. |

The side panel shows audit history (with score deltas), active exceptions, scheduled audits and the codex. It all comes from the agent's synced state, so it updates live and survives reloads.

---

## Architecture

```mermaid
flowchart LR
    UI["React chat UI<br/>useAgent + useAgentChat"]
    subgraph Worker["Cloudflare Worker (src/server.ts)"]
        Router["routeAgentRequest<br/>+ static assets"]
        subgraph DO["CodexAgent: Durable Object (AIChatAgent)"]
            Chat["Chat loop<br/>streamText, 6 tools"]
            State[("Synced state<br/>customRules, lastAudit,<br/>history, exceptions, schedules")]
            SQL[("SQLite<br/>audits, findings, exceptions")]
            Sched["Scheduler<br/>daily cron, 1-min demo,<br/>exception expiry"]
        end
        subgraph WF["AuditWorkflow (durable steps)"]
            S1["fetch-repo-meta"] --> S2["fetch-tree"] --> S3["fetch-files"]
            S3 --> S4["evaluate-rules<br/>(pure TS engine)"] --> S5["llm-triage"] --> S6["persist"]
        end
    end
    GH["GitHub REST API +<br/>raw.githubusercontent.com"]
    AI["Workers AI<br/>Llama 3.3 70B"]

    UI <-- "WebSocket: chat, state, approvals" --> Router
    Router --> Chat
    Chat --> AI
    Chat -- "runWorkflow" --> S1
    Sched -- "runScheduledAudit" --> S1
    S1 & S2 & S3 --> GH
    S5 --> AI
    S6 -- "RPC saveAuditReport" --> SQL
    WF -. "onWorkflowProgress / Complete / Error" .-> State
    State -- "broadcast" --> UI
```

**How an audit flows**

1. The chat turn calls `startAudit`. The agent starts an `AuditWorkflow` instance and waits up to 120 s for it.
2. Each step reports progress, and the agent writes it into `state.lastAudit.steps`, which the UI renders as ticks.
3. GitHub steps retry with exponential backoff. Permanent errors (404, private repo, rate limit) return as values with a hint instead of retrying.
4. `evaluate-rules` runs the pure engine with the built-in rules, the custom rules and active exceptions.
5. `llm-triage` asks Llama for a JSON summary and top fixes. If it fails after retries, the report is still saved, marked "no triage".
6. `persist` calls back into the agent over RPC, and the report lands in SQLite.
7. The tool result goes back to Llama, which explains it. If nobody is waiting (a scheduled run), the agent posts the deterministic report plus a diff straight into the chat.

---

## Requirements → where they live

| Requirement | Implementation | Files |
|---|---|---|
| **LLM**: Llama 3.3 on Workers AI | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` via the AI SDK and `createAI({ binding })`, for chat and triage. The model id is set once, as the `MODEL_ID` var. | `wrangler.jsonc`, `src/agent/codex-agent.ts`, `src/workflows/triage.ts` |
| **Workflow / coordination**: Durable Objects and Workflows | `CodexAgent` is a SQLite-backed Durable Object (Agents SDK `AIChatAgent`). Audits run as a durable `AgentWorkflow` with per-step retries and timeouts and live progress callbacks. | `src/agent/codex-agent.ts`, `src/workflows/audit.ts`, `src/workflows/pipeline.ts`, `src/shared/audit-steps.ts` |
| **User input**: chat | React 19 chat UI on WebSocket with streaming, tool cards, approval buttons, live progress and the side panel. Served by the same Worker. | `src/client/**`, `src/server.ts` |
| **Memory / state** | SQLite tables for audits, findings and exceptions. Synced agent state for custom rules, last audit progress, history, exceptions and schedules. Clients cannot write state. Chat history is persisted. | `src/agent/db.ts`, `src/shared/types.ts`, `src/agent/codex-agent.ts` |
| Human-in-the-loop exceptions | `requestException` uses `needsApproval`; the UI renders Approve / Reject. Expiry is scheduled. | `src/agent/tools.ts`, `src/client/components/ToolCall.tsx` |
| Scheduled re-audits | `this.schedule(cron \| seconds, "runScheduledAudit")` | `src/agent/codex-agent.ts` |
| Audit diff | Pure rule-by-rule diff with score delta | `src/codex/diff.ts`, `src/agent/report-view.ts` |
| Deterministic rules | 10 rules, one file each, plus declarative custom rules | `src/codex/rules/*.ts`, `src/codex/engine.ts`, `src/codex/custom-rules.ts` |

### The codex

| Rule | Severity | Passes when |
|---|---|---|
| `no-secrets-in-tree` | critical | No committed files that typically hold secrets (`.env`, `*.pem`, `*.key`, `id_rsa`, …) |
| `ci-present` | high | At least one GitHub Actions workflow exists |
| `pinned-actions` | high | Every `uses:` is pinned to a full 40-character commit SHA |
| `dockerfile-nonroot` | high | Every Dockerfile's final stage sets a non-root `USER` (passes if there's no Dockerfile) |
| `codeowners-present` | medium | A `CODEOWNERS` exists in the root, `.github/` or `docs/` |
| `security-policy` | medium | A `SECURITY.md` exists in the root, `.github/` or `docs/` |
| `license-present` | medium | A `LICENSE` or `COPYING` file exists in the root |
| `dependabot-or-renovate` | medium | Dependabot or Renovate is configured |
| `lockfile-present` | medium | A root `package.json` has a committed lockfile |
| `readme-present` | low | A root README over 300 bytes exists |

**Score** = 100 − (25 per critical + 15 per high + 8 per medium + 3 per low failure), floored at 0. Waived findings cost nothing but still appear in the report.

This repository scores **100** on its own codex, and `test/self-audit.test.ts` enforces that in CI.

---

## Run it locally

Prerequisites: Node 22+ and a Cloudflare account. Workers AI is a remote binding, so local dev calls the real model.

```sh
npm install
npx wrangler login            # once; needed for the Workers AI binding
npm run dev                   # http://localhost:5173
```

Optional GitHub token, which raises GitHub's limit from 60 to 5,000 requests per hour:

```sh
cp .dev.vars.example .dev.vars    # then set GITHUB_TOKEN=… (fine-grained, public repositories read-only)
```

`npm run dev:local` runs without Cloudflare credentials. Everything works except calls to the LLM.

### Checks

```sh
npm run typecheck   # tsc -b across worker, client, unit tests, integration tests and Node configs
npm run lint        # oxlint, warnings fail
npm test            # 258 tests: unit (Node) + integration (workerd)
npm run build
```

## Deploy

```sh
npm run deploy                          # vite build && wrangler deploy
npx wrangler secret put GITHUB_TOKEN    # strongly recommended in production (see Limitations)
```

The deploy creates the `CodexAgent` Durable Object (SQLite) and the `codex-audit-workflow` Workflow, and binds Workers AI. No other resources are needed.

---

## Design decisions

- **The rules decide; the LLM explains.** Pass or fail, the score and the diff are pure functions with no Cloudflare imports, unit-tested in Node. Llama only gets compact, structured results: at most about 2 KB of excerpts per finding, never raw files in bulk. Its triage is filtered so it can only cite rules that actually failed. If it gives fewer than three fixes, deterministic ones fill the gap.
- **Audits are a Workflow, not a tool call.** Fetching a large repo, retrying GitHub and calling an LLM can take a while and fail partway. Durable steps give retries, timeouts and resumability. The agent and UI watch progress through workflow callbacks. Permanent GitHub errors return as values, so they don't burn retries.
- **SQL lives in the agent.** Workflows run outside the Durable Object, so the `persist` step calls a typed RPC (`saveAuditReport`). Saves are idempotent (`INSERT OR IGNORE`), so a retried step can't duplicate a report.
- **State is server-authoritative.** `validateStateChange` rejects every client write. The UI only renders state; it never computes the panel itself.
- **Custom rules are data, not code.** The LLM can add `{ id, severity, description, kind: "file-exists", anyOf }`, and the engine compiles it. The model never runs code.
- **Approval is enforced by the SDK.** `requestException` uses `needsApproval`, so it only runs after a human clicks Approve, and validation failures skip the prompt entirely.
- **Taming Llama 3.3 for tool use** (found in real end-to-end runs, written up in `docs/API_NOTES.md`):
  - at most one tool round per turn;
  - an answer step with tools disabled, to stop repeated calls and the model echoing tool JSON as text;
  - tolerance for arrays sent as JSON strings;
  - the reply format put in the tool result rather than only the system prompt;
  - exactly 6 tools.
- **Docs over assumptions.** Each API was checked against current Cloudflare docs before use. Differences from the original brief (for example `@cloudflare/vitest-plugin`, `isStepCount`, `exports` instead of `SELF`, the `exports` form for Durable Objects) are recorded in [`docs/API_NOTES.md`](docs/API_NOTES.md), and decisions per phase in [`docs/PLAN.md`](docs/PLAN.md).

## Testing

- **Unit (Node, 245 tests):** every rule with passing and failing fixtures; the engine, exceptions and custom rules; the GitHub client and snapshot budgets with mocked `fetch`; tool input handling and normalization; the audit pipeline under a fake step runner with retry semantics (404, rate limit, empty repo, transient 5xx); triage guardrails; the diff; the abuse limits.
- **Integration (workerd, 13 tests):** routing, then the real agent → real Workflow engine → RPC persist → SQLite → synced state, with only network steps mocked via `introspectWorkflow`. Covers exceptions honored on re-audit, LLM failure degrading gracefully, GitHub 404, schedules that replace instead of stacking, a scheduled audit posting to chat, and the abuse limits (schedule cap, 7-day expiry, hourly audit limit).
- **CI:** read-only permissions, actions pinned to commit SHAs, then typecheck, both test projects and build. Dependabot keeps npm packages and actions current.

## Project layout

```
src/
  server.ts            Worker entry: routeAgentRequest, exports CodexAgent + AuditWorkflow
  codex/               Pure engine: types, 10 rules, engine, score, custom rules, diff
  github/              GitHub client, repo-ref parsing, typed errors, snapshot builder with byte budgets
  agent/               CodexAgent, SQLite layer, tools, system prompt, intent and step policy, report views, abuse limits
  workflows/           AuditWorkflow, pipeline steps and retry configs, LLM triage, error encoding
  shared/              Types shared by the Worker and the UI (state, audit steps)
  client/              React UI: chat, tool cards with approvals, live progress, side panel
test/                  Unit tests (Node) · test/integration: Workers runtime tests
docs/                  API_NOTES.md (verified APIs and differences) · PLAN.md (decisions per phase)
```

---

## Limitations

- **Public repositories only.** Private repos are refused on purpose; the token is only used for rate limits.
- **GitHub rate limits.** Without `GITHUB_TOKEN`, GitHub allows 60 API requests per hour per IP. Workers share outgoing IPs, so production audits can fail with a rate-limit error. Set the secret.
- **Size budgets.** Huge repos are capped (about 700 KB of paths, 64 KB per file, 700 KB of file content in total), and the report flags when a tree was truncated.
- **File-existence custom rules only.** Custom rules can require a file at one of several paths; content checks need code.
- **One audit at a time per session.** A second request while one is running is refused rather than queued.
- **Abuse limits per session.** At most 10 audits per rolling hour (the refusal says when to retry), at most 2 scheduled re-audits, and daily re-audits cancel themselves after 7 days. The constants are in `src/agent/limits.ts`. A new session id starts fresh limits, so these curb runaway use rather than determined abuse.
- **LLM quirks.** Llama 3.3 sometimes paraphrases loosely. Findings and scores are deterministic and always cited by rule id, but the prose can vary.
- **No authentication.** Each browser session gets its own agent instance (a random session id), but there are no user accounts or shared team workspaces.
- **Bundle size.** The client is a single 224 KB (gzip) chunk.

## Next steps

- **Open fix PRs:** turn "how do I fix X" into a branch plus a pull request through a GitHub App, with the human approving the PR rather than just the exception.
- **Org-wide audits:** fan out across an org, with a dashboard of scores over time.
- **Richer custom rules:** content patterns ("workflow files must set `permissions:`") using a small, safe rule language instead of code.
- **Sign-in and shared codexes:** Cloudflare Access, a team-level codex and exception approvals limited to codex owners.
- **Notifications:** post scheduled-audit regressions to Slack or email, not only to chat.
- **Smaller bundle:** code-split the markdown renderer and lazy-load the side panel.

---

## How this was built

Built with Claude Code in phases (research and scaffold → engine → agent and UI → workflow → memory features → tests, CI and deploy → README). Each phase was checked, committed and reviewed before the next began. Every prompt is recorded verbatim in [`PROMPTS.md`](PROMPTS.md), and the full session transcript is in [`docs/claude-code-session.md`](docs/claude-code-session.md).

## License

[MIT](LICENSE)
