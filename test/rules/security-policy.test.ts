import { describe, expect, it } from "vitest";
import { securityPolicy } from "../../src/codex/rules/security-policy";
import { snap } from "../fixtures";

describe("security-policy", () => {
	it.each(["SECURITY.md", ".github/SECURITY.md", "docs/security.md"])("passes with %s", (p) => {
		expect(securityPolicy.evaluate(snap({}, [p])).passed).toBe(true);
	});
	it("fails without SECURITY.md", () => {
		expect(securityPolicy.evaluate(snap({}, ["README.md"]))).toMatchObject({ passed: false, severity: "medium" });
	});
});
