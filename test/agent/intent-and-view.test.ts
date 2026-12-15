import { describe, expect, it } from "vitest";
import { detectAuditIntent, lastUserText } from "../../src/agent/intent";
import { systemPrompt } from "../../src/agent/prompts";
import { MAX_FINDING_EXCERPT, reportForModel } from "../../src/agent/report-view";
import { BUILT_IN_RULES } from "../../src/codex/rules/index";
import { reportFor } from "./fake-host";

describe("detectAuditIntent", () => {
	it.each(["Audit github.com/acme/demo", "please re-audit https://github.com/acme/demo", "scan github.com/acme/demo"])("detects %s", (t) => {
		expect(detectAuditIntent(t)).toEqual({ owner: "acme", repo: "demo" });
	});
	it.each(["Re-audit github.com/acme/demo every day", "How do I fix CODEOWNERS?", "audit my repo"])("ignores %s", (t) => {
		expect(detectAuditIntent(t)).toBeNull();
	});
});

describe("lastUserText", () => {
	it("returns the most recent user message text", () => {
		const msgs = [
			{ role: "user", parts: [{ type: "text", text: "first" }] },
			{ role: "assistant", parts: [{ type: "text", text: "ok" }] },
			{ role: "user", parts: [{ type: "text", text: "second" }, { type: "file" }] },
		];
		expect(lastUserText(msgs).trim()).toBe("second");
	});
});

describe("reportForModel", () => {
	it("caps evidence per finding at ~2 KB", () => {
		const report = reportFor("acme/demo", (s) => {
			s.paths.push(...Array.from({ length: 200 }, (_, i) => `keys/very/long/path/to/secret-material-${i}.pem`));
		});
		const view = reportForModel(report, BUILT_IN_RULES);
		const secret = view.failed.find((f) => f.ruleId === "no-secrets-in-tree");
		expect(JSON.stringify(secret?.evidence).length).toBeLessThanOrEqual(MAX_FINDING_EXCERPT + 200);
	});
	it("lists waived findings separately and excludes them from failed", () => {
		const report = reportFor("acme/demo");
		report.findings = report.findings.map((f) =>
			f.ruleId === "license-present" ? { ...f, passed: false, waived: { reason: "internal", expiresAt: "2027-01-01" } } : f,
		);
		const view = reportForModel(report, BUILT_IN_RULES);
		expect(view.failed).toEqual([]);
		expect(view.waived).toEqual([{ ruleId: "license-present", reason: "internal", expiresAt: "2027-01-01" }]);
	});
});

describe("systemPrompt", () => {
	it("states the core guardrails and lists every rule id", () => {
		const p = systemPrompt({ rules: BUILT_IN_RULES, activeRepo: null, today: "2026-12-15" });
		expect(p).toMatch(/NEVER decide/);
		expect(p).toMatch(/Never invent findings/);
		expect(p).toMatch(/cite rule ids/i);
		for (const r of BUILT_IN_RULES) expect(p).toContain(`\`${r.id}\``);
		expect(p.length).toBeLessThan(4000); // keep the prompt small for a 24k window
	});
});
