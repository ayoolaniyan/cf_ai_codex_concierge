# Codex Concierge

An AI chat agent on Cloudflare that audits a public GitHub repository against a configurable
**engineering codex** (policy rules), explains the findings, proposes exact fixes, and runs an
exception workflow that requires human approval.

**The rules decide; the LLM explains.** Ten built-in rules are deterministic TypeScript; Llama 3.3
on Workers AI only triages and explains, and it is guarded so it cannot invent findings.

Built with the Agents SDK (Durable Object with SQLite memory), Cloudflare Workflows, Workers AI and
a React chat UI served from the same Worker.

> The full README (architecture, requirement map, run and deploy steps, design decisions) is written
> in Phase 6. See [`docs/PLAN.md`](docs/PLAN.md) and [`PROMPTS.md`](PROMPTS.md) meanwhile.

**Live demo:** https://cf-ai-codex-concierge.omobolaolaniyan.workers.dev

## Quick start

```sh
npm install
npm run dev        # needs `wrangler login` (Workers AI is a remote binding)
npm run typecheck && npm test
```

In production, set an optional GitHub token to avoid the shared unauthenticated rate limit:

```sh
npx wrangler secret put GITHUB_TOKEN   # fine-grained, public repositories read-only
```
