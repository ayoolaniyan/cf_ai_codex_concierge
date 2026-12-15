import { describe, expect, it } from "vitest";
import { codexRules } from "../src/codex/custom-rules";
import { activeExceptions, collectRequiredFiles, evaluate } from "../src/codex/engine";
import { BUILT_IN_RULES } from "../src/codex/rules/index";
import { computeScore } from "../src/codex/score";
import type { Finding, Rule } from "../src/codex/types";
import { compliantSnapshot, snap } from "./fixtures";

const NOW = new Date("2026-12-15T12:00:00Z");
const finding = (severity: Finding["severity"], passed = false, waived = false): Finding => ({
	ruleId: `r-${severity}`,
	severity,
	passed,
	message: "",
	...(waived ? { waived: { reason: "x", expiresAt: "2027-01-01T00:00:00Z" } } : {}),
});

describe("computeScore", () => {
	it("deducts critical 25, high 15, medium 8, low 3", () => {
		expect(computeScore([finding("critical"), finding("high"), finding("medium"), finding("low")])).toBe(100 - 51);
	});
	it("ignores passed and waived findings", () => {
		expect(computeScore([finding("critical", true), finding("critical", false, true)])).toBe(100);
	});
	it("floors at 0", () => {
		expect(computeScore(Array.from({ length: 5 }, () => finding("critical")))).toBe(0);
	});
});

describe("evaluate", () => {
	it("scores a fully compliant repo 100 with all 10 built-in rules", () => {
		const result = evaluate(compliantSnapshot(), { now: NOW });
		expect(result.findings).toHaveLength(10);
		expect(result.findings.filter((f) => !f.passed)).toEqual([]);
		expect(result.score).toBe(100);
	});

	it("scores an empty repo deterministically", () => {
		const result = evaluate(snap({}, ["main.go"]), { now: NOW });
		const failed = result.findings.filter((f) => !f.passed).map((f) => f.ruleId).sort();
		expect(failed).toEqual(["ci-present", "codeowners-present", "dependabot-or-renovate", "license-present", "readme-present", "security-policy"]);
		// low 3 + medium 8×4 + high 15 = 50
		expect(result.score).toBe(50);
		expect(result.summary).toMatchObject({ total: 10, passed: 4, failed: 6, waived: 0 });
		expect(result.summary.failedBySeverity).toEqual({ low: 1, medium: 4, high: 1, critical: 0 });
	});

	it("waives failed findings with an active exception and restores the score", () => {
		const s = compliantSnapshot();
		s.files[".github/workflows/ci.yml"] = "steps:\n  - uses: actions/checkout@v4\n";
		expect(evaluate(s, { now: NOW }).score).toBe(85);

		const result = evaluate(s, {
			now: NOW,
			exceptions: [{ ruleId: "pinned-actions", reason: "We vendor our actions", expiresAt: "2027-03-15T00:00:00Z" }],
		});
		const pinned = result.findings.find((f) => f.ruleId === "pinned-actions");
		expect(pinned).toMatchObject({ passed: false, waived: { reason: "We vendor our actions" } });
		expect(result.score).toBe(100);
		expect(result.summary).toMatchObject({ failed: 0, waived: 1 });
	});

	it("ignores expired exceptions", () => {
		const s = snap({}, ["main.go"]);
		const result = evaluate(s, { now: NOW, exceptions: [{ ruleId: "ci-present", reason: "old", expiresAt: "2026-12-15T12:00:00Z" }] });
		expect(result.findings.find((f) => f.ruleId === "ci-present")?.waived).toBeUndefined();
	});

	it("never attaches waivers to passing findings", () => {
		const result = evaluate(compliantSnapshot(), {
			now: NOW,
			exceptions: [{ ruleId: "license-present", reason: "n/a", expiresAt: "2027-01-01T00:00:00Z" }],
		});
		expect(result.findings.every((f) => f.waived === undefined)).toBe(true);
	});

	it("turns a crashing rule into a failed finding instead of aborting the audit", () => {
		const broken: Rule = {
			id: "broken",
			severity: "low",
			description: "",
			rationale: "",
			requiredFiles: () => [],
			evaluate: () => {
				throw new Error("boom");
			},
		};
		const result = evaluate(compliantSnapshot(), { rules: [...BUILT_IN_RULES, broken], now: NOW });
		expect(result.findings.at(-1)).toMatchObject({ ruleId: "broken", passed: false, message: expect.stringContaining("boom") });
		expect(result.score).toBe(97);
	});

	it("caps evidence size", () => {
		const paths = Array.from({ length: 50 }, (_, i) => `secrets/k${i}.pem`);
		const f = evaluate(snap({}, paths), { now: NOW }).findings.find((x) => x.ruleId === "no-secrets-in-tree");
		expect(f?.evidence?.length).toBeLessThanOrEqual(20);
	});

	it("evaluates custom rules alongside built-ins", () => {
		const rules = codexRules([{ id: "changelog", severity: "low", description: "CHANGELOG exists", kind: "file-exists", anyOf: ["CHANGELOG.md"] }]);
		const result = evaluate(compliantSnapshot(), { rules, now: NOW });
		expect(result.findings).toHaveLength(11);
		expect(result.score).toBe(97);
	});
});

describe("collectRequiredFiles", () => {
	it("returns the deduplicated union of files the rules need, only if they exist", () => {
		const paths = ["README.md", ".github/workflows/ci.yml", "Dockerfile", "src/a.ts", "LICENSE"];
		expect(collectRequiredFiles(paths).sort()).toEqual([".github/workflows/ci.yml", "Dockerfile", "README.md"]);
	});
	it("caps the number of files", () => {
		const paths = Array.from({ length: 100 }, (_, i) => `.github/workflows/w${i}.yml`);
		const many: Rule = { ...BUILT_IN_RULES[0]!, requiredFiles: (p) => p };
		expect(collectRequiredFiles(paths, [many]).length).toBe(40);
	});
});

describe("activeExceptions", () => {
	it("keeps the longest-lived unexpired exception per rule and drops invalid dates", () => {
		const active = activeExceptions(
			[
				{ ruleId: "a", reason: "short", expiresAt: "2027-01-01T00:00:00Z" },
				{ ruleId: "a", reason: "long", expiresAt: "2027-06-01T00:00:00Z" },
				{ ruleId: "b", reason: "bad", expiresAt: "not-a-date" },
				{ ruleId: "c", reason: "expired", expiresAt: "2020-01-01T00:00:00Z" },
			],
			NOW,
		);
		expect([...active.keys()]).toEqual(["a"]);
		expect(active.get("a")?.reason).toBe("long");
	});
});
