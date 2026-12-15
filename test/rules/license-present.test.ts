import { describe, expect, it } from "vitest";
import { licensePresent } from "../../src/codex/rules/license-present";
import { snap } from "../fixtures";

describe("license-present", () => {
	it.each(["LICENSE", "LICENSE.md", "license.txt", "COPYING", "LICENSE-MIT"])("passes with %s", (p) => {
		expect(licensePresent.evaluate(snap({}, [p])).passed).toBe(true);
	});
	it("fails without a license", () => {
		expect(licensePresent.evaluate(snap({}, ["README.md"]))).toMatchObject({ passed: false, severity: "medium" });
	});
	it("ignores nested license files", () => {
		expect(licensePresent.evaluate(snap({}, ["vendor/lib/LICENSE"])).passed).toBe(false);
	});
});
