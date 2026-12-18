import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { collectRequiredFiles, evaluate } from "../src/codex/engine";

/**
 * Dogfooding: this repository must score 100 on its own codex. Audits the files git would
 * publish (tracked + untracked-but-not-ignored), exactly as GitHub's tree would list them.
 */
describe("self-audit", () => {
	it("this repo passes every built-in rule", () => {
		const paths = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8" })
			.split("\n")
			.filter((p) => p && existsSync(p));
		const files = Object.fromEntries(collectRequiredFiles(paths).map((p) => [p, readFileSync(p, "utf8")]));
		const result = evaluate({ owner: "self", repo: "cf_ai_codex_concierge", defaultBranch: "main", paths, files });

		expect(result.findings.filter((f) => !f.passed).map((f) => `${f.ruleId}: ${f.message}`)).toEqual([]);
		expect(result.score).toBe(100);
	});
});
