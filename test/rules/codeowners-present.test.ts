import { describe, expect, it } from "vitest";
import { codeownersPresent } from "../../src/codex/rules/codeowners-present";
import { snap } from "../fixtures";

describe("codeowners-present", () => {
	it.each(["CODEOWNERS", ".github/CODEOWNERS", "docs/CODEOWNERS"])("passes with %s", (p) => {
		expect(codeownersPresent.evaluate(snap({}, [p])).passed).toBe(true);
	});
	it("fails without CODEOWNERS", () => {
		expect(codeownersPresent.evaluate(snap({}, ["README.md"]))).toMatchObject({ passed: false, severity: "medium" });
	});
	it("fails for CODEOWNERS in an unsupported location", () => {
		expect(codeownersPresent.evaluate(snap({}, ["src/CODEOWNERS"])).passed).toBe(false);
	});
});
