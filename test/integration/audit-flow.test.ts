import { introspectWorkflow, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { getAgentByName } from "agents";
import { describe, expect, it } from "vitest";
import type { CodexAgent } from "../../src/agent/codex-agent";
import type { AuditOutcome } from "../../src/agent/tools";
import type { RepoMeta } from "../../src/github/client";
import type { Triage } from "../../src/shared/types";

/**
 * Integration tests in the real Workers runtime: Durable Object agent, SQLite,
 * synced state, scheduler and the AuditWorkflow engine. Only the network-facing
 * steps (GitHub fetches, LLM triage) are replaced via Workflow step mocks;
 * evaluate-rules and persist (RPC back into the agent) run for real.
 */

const SHA = "8e5e7e5ab8b370d6c329ec480221332ada57f0ab";
const README = `# Demo\n\n${"Useful words about this project. ".repeat(20)}`;

const meta: RepoMeta = {
	owner: "acme",
	repo: "demo",
	defaultBranch: "main",
	private: false,
	archived: false,
	htmlUrl: "https://github.com/acme/demo",
	description: null,
};

/** Fails exactly codeowners-present (medium, -8) and pinned-actions (high, -15) → score 77. */
const files: Record<string, string> = {
	"README.md": README,
	".github/workflows/ci.yml": "steps:\n  - uses: actions/checkout@v4\n",
};
const paths = [...Object.keys(files), "LICENSE", ".github/dependabot.yml", "SECURITY.md", "src/index.ts"];

const triage: Triage = {
	summary: "Two gaps: unpinned actions and no CODEOWNERS.",
	topFixes: [
		{ ruleId: "pinned-actions", title: "Pin actions to SHAs", why: "Tags are mutable." },
		{ ruleId: "invented-rule", title: "Should be dropped", why: "Not a real failure." },
	],
};

type Modifier = Parameters<Parameters<Awaited<ReturnType<typeof introspectWorkflow>>["modifyAll"]>[0]>[0];

/** Mocks the I/O steps of every AuditWorkflow instance started inside `fn`. */
async function withMockedWorkflow<T>(fn: () => Promise<T>, extra?: (m: Modifier) => Promise<void>): Promise<T> {
	const introspector = await introspectWorkflow(env.AUDIT_WORKFLOW);
	try {
		await introspector.modifyAll(async (m) => {
			await m.disableRetryDelays();
			await m.mockStepResult({ name: "fetch-repo-meta" }, { ok: true, value: meta });
			await m.mockStepResult({ name: "fetch-tree" }, { ok: true, value: { commitSha: SHA, paths, truncated: false } });
			await m.mockStepResult({ name: "fetch-files" }, { ok: true, value: files });
			if (extra) await extra(m);
			else await m.mockStepResult({ name: "llm-triage" }, triage);
		});
		return await fn();
	} finally {
		await introspector.dispose();
	}
}

/** RPC stubs wrap union results in a type TS cannot narrow; restore the declared type. */
const runAudit = async (stub: DurableObjectStub<CodexAgent>, repo: string): Promise<AuditOutcome> =>
	(await stub.audit({ owner: "acme", repo })) as unknown as AuditOutcome;

const agent = (name: string) => getAgentByName<Env, CodexAgent>(env.CodexAgent, name);
const stateOf = (stub: DurableObjectStub<CodexAgent>) => runInDurableObject(stub, async (instance: CodexAgent) => instance.state);

describe("audit flow: agent → AuditWorkflow → agent", () => {
	it("runs the workflow, persists the report over RPC and syncs live progress into state", async () => {
		const stub = await agent("it-happy");
		const outcome = await withMockedWorkflow(() => runAudit(stub, "demo"));

		expect(outcome.ok).toBe(true);
		if (outcome.ok !== true) return;
		expect(outcome.report).toMatchObject({ repo: "acme/demo", commitSha: SHA, score: 77, triageStatus: "ok" });
		expect(outcome.report.findings.filter((f) => !f.passed).map((f) => f.ruleId)).toEqual(["codeowners-present", "pinned-actions"]);
		// Triage guardrail ran inside the workflow: the invented rule was dropped.
		expect(outcome.report.triage?.topFixes.map((f) => f.ruleId)).toEqual(["pinned-actions"]);

		const state = await stateOf(stub);
		expect(state.activeRepo).toBe("acme/demo");
		expect(state.lastAudit).toMatchObject({ status: "complete", score: 77 });
		expect(state.lastAudit.steps.map((s) => s.status)).toEqual(Array(6).fill("complete"));
		expect(state.history.map((h) => h.score)).toEqual([77]);

		const stored = await stub.recentAudits("acme/demo", 5);
		expect(stored).toHaveLength(1);
		expect(stored[0]?.findings).toHaveLength(10);
	});

	it("honors approved exceptions on the next audit and the diff shows it", async () => {
		const stub = await agent("it-exception");
		await withMockedWorkflow(() => runAudit(stub, "demo"));
		await stub.addException({ repo: "acme/demo", ruleId: "pinned-actions", reason: "We vendor our actions", days: 30 });

		const second = await withMockedWorkflow(() => runAudit(stub, "demo"));
		if (second.ok !== true) throw new Error("expected success");
		expect(second.report.score).toBe(92);
		expect(second.report.findings.find((f) => f.ruleId === "pinned-actions")?.waived?.reason).toBe("We vendor our actions");

		const state = await stateOf(stub);
		expect(state.exceptions.map((e) => e.ruleId)).toEqual(["pinned-actions"]);
		expect(state.history.map((h) => h.score)).toEqual([92, 77]);
		// The expiry reminder was scheduled with the agent scheduler.
		const schedules = await runInDurableObject(stub, (i: CodexAgent) => i.listSchedules());
		expect(schedules.some((s) => s.callback === "onExceptionExpired")).toBe(true);
	});

	it("still saves the deterministic report when LLM triage fails after retries", async () => {
		const stub = await agent("it-llm-down");
		const outcome = await withMockedWorkflow(
			() => runAudit(stub, "demo"),
			(m) => m.mockStepError({ name: "llm-triage" }, new Error("Workers AI unavailable")),
		);
		if (outcome.ok !== true) throw new Error("expected success");
		expect(outcome.report).toMatchObject({ score: 77, triageStatus: "unavailable", triage: null });
		const state = await stateOf(stub);
		expect(state.lastAudit.steps.find((s) => s.id === "llm-triage")).toMatchObject({ status: "error" });
		expect(state.lastAudit.steps.find((s) => s.id === "persist")).toMatchObject({ status: "complete" });
	});

	it("reports GitHub errors with a hint and stores nothing", async () => {
		const stub = await agent("it-404");
		const introspector = await introspectWorkflow(env.AUDIT_WORKFLOW);
		try {
			await introspector.modifyAll(async (m) => {
				await m.mockStepResult(
					{ name: "fetch-repo-meta" },
					{ ok: false, error: "Repository not found (or it is private).", hint: "Check the owner/repo spelling." },
				);
			});
			const outcome = await runAudit(stub, "missing");
			expect(outcome).toEqual({ ok: false, error: "Repository not found (or it is private).", hint: "Check the owner/repo spelling." });
		} finally {
			await introspector.dispose();
		}
		const state = await stateOf(stub);
		expect(state.lastAudit.status).toBe("error");
		expect(state.lastAudit.steps[0]).toMatchObject({ id: "fetch-repo-meta", status: "error" });
		expect(await stub.recentAudits("acme/missing", 5)).toEqual([]);
	});
});

describe("scheduler", () => {
	it("schedules daily re-audits without stacking duplicates, and cancels them", async () => {
		const stub = await agent("it-schedule");
		await stub.scheduleReaudit("acme/demo", "daily");
		const second = await stub.scheduleReaudit("acme/demo", "daily");
		if (!second.ok) throw new Error(second.error);
		expect(second.schedules).toEqual([expect.objectContaining({ cadence: "daily", cron: "0 8 * * *" })]);

		const off = await stub.scheduleReaudit("acme/demo", "off");
		expect(off).toMatchObject({ ok: true, cancelled: 1, schedules: [] });
		expect((await stateOf(stub)).schedules).toEqual([]);
	});

	it("a scheduled audit posts its report and a diff into the chat history", async () => {
		const stub = await agent("it-scheduled-run");
		await withMockedWorkflow(() => runAudit(stub, "demo"));

		await withMockedWorkflow(async () => {
			await stub.runScheduledAudit({ repo: "acme/demo" });
			// No chat turn is waiting, so onWorkflowComplete posts to chat; poll until it lands.
			for (let i = 0; i < 100; i++) {
				const done = await runInDurableObject(stub, (a: CodexAgent) => a.messages.length > 0);
				if (done) break;
				await new Promise((r) => setTimeout(r, 100));
			}
		});

		const messages = await runInDurableObject(stub, (a: CodexAgent) => a.messages);
		const text = messages.at(-1)?.parts.map((p) => (p.type === "text" ? p.text : "")).join("") ?? "";
		expect(messages.at(-1)?.role).toBe("assistant");
		expect(text).toContain("Audit of `acme/demo` complete: score 77/100");
		expect(text).toContain("score 77 → 77 (0)");
	});
});

describe("abuse limits", () => {
	const auditSchedules = (stub: DurableObjectStub<CodexAgent>) =>
		runInDurableObject(stub, async (a: CodexAgent) => (await a.listSchedules()).filter((s) => s.callback === "runScheduledAudit"));
	const lastMessage = (stub: DurableObjectStub<CodexAgent>) =>
		runInDurableObject(stub, (a: CodexAgent) => a.messages.at(-1)?.parts.map((p) => (p.type === "text" ? p.text : "")).join("") ?? "");

	it("caps active schedules at 2 per session, but re-scheduling a repo replaces instead of counting", async () => {
		const stub = await agent("it-schedule-cap");
		expect(await stub.scheduleReaudit("acme/one", "daily")).toMatchObject({ ok: true });
		expect(await stub.scheduleReaudit("acme/two", "once")).toMatchObject({ ok: true });

		const third = await stub.scheduleReaudit("acme/three", "daily");
		expect(third).toEqual({ ok: false, error: expect.stringContaining("at most 2 scheduled re-audits per session") });
		expect(await stub.scheduleReaudit("acme/three", "once")).toMatchObject({ ok: false });
		expect(await auditSchedules(stub)).toHaveLength(2);

		// Replacing acme/one's daily schedule is allowed at the cap.
		expect(await stub.scheduleReaudit("acme/one", "daily")).toMatchObject({ ok: true, cancelled: 1 });
		// Cancelling frees a slot.
		await stub.scheduleReaudit("acme/two", "off");
		expect(await stub.scheduleReaudit("acme/three", "daily")).toMatchObject({ ok: true });
		expect((await stateOf(stub)).schedules.map((s) => s.repo).sort()).toEqual(["acme/one", "acme/three"]);
	});

	it("daily schedules carry a 7-day expiry, and the expiry one-shot cancels them and tells the chat", async () => {
		const stub = await agent("it-schedule-expiry");
		const before = Date.now();
		await stub.scheduleReaudit("acme/demo", "daily");

		const [summary] = (await stateOf(stub)).schedules;
		const ttl = Date.parse(summary?.expiresAt ?? "") - before;
		expect(ttl).toBeGreaterThanOrEqual(7 * 86_400_000 - 5_000);
		expect(ttl).toBeLessThanOrEqual(7 * 86_400_000 + 5_000);

		const expiry = await runInDurableObject(stub, async (a: CodexAgent) => (await a.listSchedules()).find((s) => s.callback === "onScheduleExpired"));
		expect(expiry?.payload).toMatchObject({ repo: "acme/demo", scheduleId: summary?.id });

		await stub.onScheduleExpired(expiry?.payload as { scheduleId: string; repo: string });
		expect(await auditSchedules(stub)).toEqual([]);
		expect((await stateOf(stub)).schedules).toEqual([]);
		expect(await lastMessage(stub)).toContain("Daily re-audit of `acme/demo` expired");
	});

	it("an expired daily schedule that still fires cancels itself instead of auditing", async () => {
		const stub = await agent("it-schedule-backstop");
		const expiresAt = new Date(Date.now() - 1_000).toISOString();
		await runInDurableObject(stub, (a: CodexAgent) => a.schedule("0 8 * * *", "runScheduledAudit", { repo: "acme/demo", expiresAt }));

		await stub.runScheduledAudit({ repo: "acme/demo", expiresAt });
		expect(await auditSchedules(stub)).toEqual([]);
		expect((await stateOf(stub)).lastAudit.status).toBe("idle");
		expect(await lastMessage(stub)).toContain("expired");
	});

	it("allows 10 audits per hour per session, then refuses with a clear message", async () => {
		const stub = await agent("it-rate-limit");
		// Nine audits in the last hour, plus one outside the window that must not count.
		await runInDurableObject(stub, (a: CodexAgent) => {
			const now = Date.now();
			for (let i = 0; i < 9; i++) a.sql`INSERT INTO audit_starts (started_at) VALUES (${now - (i + 1) * 60_000})`;
			a.sql`INSERT INTO audit_starts (started_at) VALUES (${now - 2 * 3_600_000})`;
		});

		const tenth = await withMockedWorkflow(() => runAudit(stub, "demo"));
		expect(tenth.ok).toBe(true);

		const eleventh = await runAudit(stub, "demo");
		expect(eleventh).toEqual({ ok: false, error: expect.stringMatching(/^Audit limit reached: at most 10 audits per hour in this session\. Try again in \d+ minutes?\.$/) });
		// The refused audit started nothing and left the last result in place.
		expect((await stateOf(stub)).lastAudit).toMatchObject({ status: "complete", score: 77 });
		expect(await stub.recentAudits("acme/demo", 5)).toHaveLength(1);
	});
});
