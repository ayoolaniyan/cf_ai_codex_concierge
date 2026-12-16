import type { ToolExecutionOptions } from "ai";
import { describe, expect, it } from "vitest";
import { createTools } from "../../src/agent/tools";
import { GitHubError } from "../../src/github/errors";
import { FakeHost, reportFor } from "./fake-host";

const opts = { toolCallId: "t1", messages: [] } as unknown as ToolExecutionOptions<unknown>;

// Tool#execute and needsApproval are optional in the AI SDK types; ours are always defined.
type AnyFn = (input: never, options: ToolExecutionOptions<unknown>) => unknown;
async function run(fn: AnyFn | undefined, input: unknown) {
	if (!fn) throw new Error("missing function");
	return (await fn(input as never, opts)) as Record<string, unknown>;
}

describe("startAudit", () => {
	it("parses URLs, runs the audit and returns a compact report", async () => {
		const host = new FakeHost();
		const out = await run(createTools(host).startAudit.execute as AnyFn, { repo: "`https://github.com/Acme/Demo`" });
		expect(host.auditCalls).toEqual([{ owner: "Acme", repo: "Demo" }]);
		expect(out).toMatchObject({ repo: "acme/demo", score: 100, failed: [] });
		expect(JSON.stringify(out)).not.toContain("This project does useful things"); // no raw file contents
	});
	it("rejects invalid repos without calling GitHub", async () => {
		const host = new FakeHost();
		const out = await run(createTools(host).startAudit.execute as AnyFn, { repo: "not a repo" });
		expect(out.error).toContain("not a valid GitHub repository");
		expect(host.auditCalls).toHaveLength(0);
	});
	it("surfaces GitHub errors with a hint", async () => {
		const host = new FakeHost();
		const e = new GitHubError("rate-limited", "GitHub API rate limit exceeded.", 403);
		host.nextAudit = { ok: false, error: e.message, hint: e.hint };
		const out = await run(createTools(host).startAudit.execute as AnyFn, { repo: "acme/demo" });
		expect(out.hint).toContain("GITHUB_TOKEN");
	});
});

describe("getLatestReport", () => {
	it("returns failed findings sorted by severity with whyItMatters", async () => {
		const host = new FakeHost();
		host.activeRepo = "acme/demo";
		host.reports.set(
			"acme/demo",
			reportFor("acme/demo", (s) => {
				s.paths = s.paths.filter((p) => p !== ".github/CODEOWNERS");
				s.paths.push(".env");
			}),
		);
		const out = await run(createTools(host).getLatestReport.execute as AnyFn, { repo: "" });
		const failed = out.failed as { ruleId: string; whyItMatters: string }[];
		expect(failed.map((f) => f.ruleId)).toEqual(["no-secrets-in-tree", "codeowners-present"]);
		expect(failed[1]?.whyItMatters).toMatch(/review/i);
	});
	it("returns one rule's detail when ruleId is given", async () => {
		const host = new FakeHost();
		host.activeRepo = "acme/demo";
		host.reports.set("acme/demo", reportFor("acme/demo"));
		const out = await run(createTools(host).getLatestReport.execute as AnyFn, { ruleId: "'license-present'" });
		expect(out).toMatchObject({ ruleId: "license-present", passed: true, ruleDescription: expect.any(String) });
	});
	it("explains when nothing has been audited", async () => {
		const out = await run(createTools(new FakeHost()).getLatestReport.execute as AnyFn, {});
		expect(out.error).toContain("No repository");
	});
});

describe("requestException", () => {
	const valid = { ruleId: "pinned-actions", reason: "We vendor our actions", days: 30 };

	it("requires human approval for a valid request", async () => {
		const host = new FakeHost();
		host.activeRepo = "acme/demo";
		expect(await (createTools(host).requestException.needsApproval as AnyFn)(valid as never, opts)).toBe(true);
	});
	it("skips the approval prompt for invalid requests and fails in execute", async () => {
		const host = new FakeHost();
		host.activeRepo = "acme/demo";
		const tools = createTools(host);
		const bad = { ...valid, ruleId: "made-up-rule" };
		expect(await (tools.requestException.needsApproval as AnyFn)(bad as never, opts)).toBe(false);
		expect(await run(tools.requestException.execute as AnyFn, bad)).toMatchObject({ approved: false, error: expect.stringContaining("Unknown rule") });
		expect(host.exceptions).toHaveLength(0);
	});
	it("needs an active repo", async () => {
		const tools = createTools(new FakeHost());
		expect(await run(tools.requestException.execute as AnyFn, valid)).toMatchObject({ approved: false });
	});
	it("stores the exception after approval, clamping days", async () => {
		const host = new FakeHost();
		host.activeRepo = "acme/demo";
		const out = await run(createTools(host).requestException.execute as AnyFn, { ...valid, days: 9999 });
		expect(out.approved).toBe(true);
		expect(host.exceptions[0]).toMatchObject({ repo: "acme/demo", ruleId: "pinned-actions", days: 365 });
	});
	it("defaults to 90 days", async () => {
		const host = new FakeHost();
		host.activeRepo = "acme/demo";
		await run(createTools(host).requestException.execute as AnyFn, { ruleId: "pinned-actions", reason: "x" });
		expect(host.exceptions[0]?.days).toBe(90);
	});
});

describe("addCustomRule", () => {
	it("adds a valid file-exists rule", async () => {
		const host = new FakeHost();
		const out = await run(createTools(host).addCustomRule.execute as AnyFn, {
			id: "changelog-present",
			severity: "low",
			description: "A CHANGELOG.md exists",
			paths: ["CHANGELOG.md"],
		});
		expect(out.added).toMatchObject({ id: "changelog-present", kind: "file-exists" });
		expect(host.rules()).toHaveLength(11);
	});
	it("refuses to redefine a built-in rule", async () => {
		const out = await run(createTools(new FakeHost()).addCustomRule.execute as AnyFn, {
			id: "security-policy",
			severity: "low",
			description: "x",
			paths: ["SECURITY.md"],
		});
		expect(out.error).toContain("built-in");
	});
});

describe("toPathList", () => {
	it.each([
		[["CHANGELOG.md"], ["CHANGELOG.md"]],
		['["CHANGELOG.md", "CHANGES.md"]', ["CHANGELOG.md", "CHANGES.md"]],
		["CHANGELOG.md, `docs/CHANGES.md`", ["CHANGELOG.md", "docs/CHANGES.md"]],
	])("normalizes %j", async (input, expected) => {
		const { toPathList } = await import("../../src/agent/tools");
		expect(toPathList(input)).toEqual(expected);
	});
});

describe("diffWithPrevious", () => {
	it("compares the two most recent audits", async () => {
		const host = new FakeHost();
		host.activeRepo = "acme/demo";
		host.reports.set("acme/demo", reportFor("acme/demo"));
		host.olderAudits.set("acme/demo", [reportFor("acme/demo", (s) => (s.paths = s.paths.filter((p) => p !== "LICENSE")))]);
		const out = await run(createTools(host).diffWithPrevious.execute as AnyFn, {});
		expect(out).toMatchObject({ scoreDelta: 8, resolved: [{ ruleId: "license-present" }] });
	});
	it("explains when there is only one audit", async () => {
		const host = new FakeHost();
		host.activeRepo = "acme/demo";
		host.reports.set("acme/demo", reportFor("acme/demo"));
		expect((await run(createTools(host).diffWithPrevious.execute as AnyFn, {})).error).toContain("Only one audit");
	});
});

describe("scheduleReaudit", () => {
	it.each([
		["daily", "daily"],
		["every day", "daily"],
		["in 1 minute", "once"],
		["once", "once"],
		["1 min demo", "once"],
		["off", "off"],
		["stop it", "off"],
	])("normalizes %j → %s", async (input, expected) => {
		const { toCadence } = await import("../../src/agent/tools");
		expect(toCadence(input)).toBe(expected);
	});
	it("schedules the active repo", async () => {
		const host = new FakeHost();
		host.activeRepo = "acme/demo";
		const out = await run(createTools(host).scheduleReaudit.execute as AnyFn, { cadence: "daily" });
		expect(host.scheduleCalls).toEqual([{ repo: "acme/demo", cadence: "daily" }]);
		expect(out).toMatchObject({ cadence: "daily", schedules: [{ cadence: "daily" }] });
	});
	it("needs a repo", async () => {
		expect((await run(createTools(new FakeHost()).scheduleReaudit.execute as AnyFn, { cadence: "daily" })).error).toBeDefined();
	});
	it("exposes exactly six tools (Llama 3.3 budget)", () => {
		expect(Object.keys(createTools(new FakeHost()))).toHaveLength(6);
	});
});
