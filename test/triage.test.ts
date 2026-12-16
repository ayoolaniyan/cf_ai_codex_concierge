import { describe, expect, it } from "vitest";
import { BUILT_IN_RULES } from "../src/codex/rules/index";
import type { Finding } from "../src/codex/types";
import { sanitizeTriage, withFallbackFixes } from "../src/workflows/triage";

const failed: Finding[] = [
	{ ruleId: "codeowners-present", severity: "medium", passed: false, message: "no CODEOWNERS" },
	{ ruleId: "no-secrets-in-tree", severity: "critical", passed: false, message: ".env committed" },
	{ ruleId: "ci-present", severity: "high", passed: false, message: "no CI" },
	{ ruleId: "readme-present", severity: "low", passed: false, message: "no README" },
];

describe("triage guardrails", () => {
	it("caps at 3 fixes and bounds string sizes", () => {
		const t = sanitizeTriage(
			{ summary: "x".repeat(2000), topFixes: failed.map((f) => ({ ruleId: f.ruleId, title: "t".repeat(500), why: "w" })) },
			failed.map((f) => f.ruleId),
		);
		expect(t.topFixes).toHaveLength(3);
		expect(t.summary.length).toBe(800);
		expect(t.topFixes[0]?.title.length).toBe(120);
	});
	it("strips leading punctuation from the summary", () => {
		expect(sanitizeTriage({ summary: ": The audit found issues.", topFixes: [] }, []).summary).toBe("The audit found issues.");
	});
	it("falls back to deterministic severity ranking when every LLM fix was filtered", () => {
		const t = withFallbackFixes({ summary: "s", topFixes: [] }, failed, BUILT_IN_RULES);
		expect(t.topFixes.map((f) => f.ruleId)).toEqual(["no-secrets-in-tree", "ci-present", "codeowners-present"]);
		expect(t.topFixes[0]?.why).toMatch(/history/);
	});
	it("keeps the LLM's fixes when there are any", () => {
		const t = withFallbackFixes({ summary: "s", topFixes: [{ ruleId: "ci-present", title: "Add CI", why: "y" }] }, failed, BUILT_IN_RULES);
		expect(t.topFixes).toHaveLength(1);
	});
});
