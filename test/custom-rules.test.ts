import { describe, expect, it } from "vitest";
import { codexRules, compileCustomRule, validateCustomRule } from "../src/codex/custom-rules";
import type { CustomRule } from "../src/codex/types";
import { snap } from "./fixtures";

const base: CustomRule = { id: "changelog", severity: "low", description: "Keep a changelog", kind: "file-exists", anyOf: ["CHANGELOG.md"] };

describe("validateCustomRule", () => {
	it("normalizes and accepts a valid rule", () => {
		const v = validateCustomRule({ ...base, id: " Changelog ", anyOf: ["./CHANGELOG.md", "CHANGELOG.md", "docs/CHANGES.md"] });
		expect(v).toEqual({ ok: true, rule: { ...base, anyOf: ["CHANGELOG.md", "docs/CHANGES.md"] } });
	});
	it.each([
		[{ ...base, id: "security-policy" }, "built-in"],
		[{ ...base, id: "Bad Id!" }, "id must be"],
		[{ ...base, anyOf: [] }, "1-10 paths"],
		[{ ...base, anyOf: ["../etc/passwd"] }, "invalid path"],
		[{ ...base, anyOf: ["/abs/path"] }, "invalid path"],
		[{ ...base, severity: "urgent" as CustomRule["severity"] }, "severity"],
	])("rejects %j", (input, error) => {
		const v = validateCustomRule(input);
		expect(v.ok).toBe(false);
		if (!v.ok) expect(v.error).toContain(error);
	});
	it("rejects duplicates of existing custom rules", () => {
		expect(validateCustomRule(base, [base]).ok).toBe(false);
	});
});

describe("compileCustomRule", () => {
	const rule = compileCustomRule({ ...base, anyOf: ["CHANGELOG.md", "CHANGES.md"] });
	it("passes when any listed path exists (case-insensitive)", () => {
		expect(rule.evaluate(snap({}, ["changes.md"])).passed).toBe(true);
	});
	it("fails when none exist", () => {
		expect(rule.evaluate(snap({}, ["README.md"]))).toMatchObject({ ruleId: "changelog", severity: "low", passed: false });
	});
});

describe("codexRules", () => {
	it("appends custom rules after the 10 built-ins and never lets them shadow a built-in", () => {
		const rules = codexRules([base, { ...base, id: "license-present" }]);
		expect(rules.map((r) => r.id).slice(10)).toEqual(["changelog"]);
		expect(rules).toHaveLength(11);
	});
});
