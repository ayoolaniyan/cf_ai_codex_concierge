import { describe, expect, it } from "vitest";
import { readmePresent } from "../../src/codex/rules/readme-present";
import { LONG_README, snap } from "../fixtures";

describe("readme-present", () => {
	it("passes for a README over 300 bytes", () => {
		expect(readmePresent.evaluate(snap({ "README.md": LONG_README })).passed).toBe(true);
	});
	it("fails when there is no README", () => {
		const f = readmePresent.evaluate(snap({}, ["src/index.ts"]));
		expect(f).toMatchObject({ passed: false, severity: "low" });
	});
	it("fails for a stub README (exactly 300 bytes is not enough)", () => {
		const f = readmePresent.evaluate(snap({ "readme.md": "x".repeat(300) }));
		expect(f.passed).toBe(false);
		expect(f.message).toContain("300 bytes");
	});
	it("counts bytes, not characters", () => {
		expect(readmePresent.evaluate(snap({ README: "é".repeat(151) })).passed).toBe(true); // 302 bytes
	});
	it("ignores READMEs outside the root", () => {
		expect(readmePresent.evaluate(snap({ "docs/README.md": LONG_README })).passed).toBe(false);
	});
	it("requests only the README file contents", () => {
		expect(readmePresent.requiredFiles(["README.md", "src/a.ts"])).toEqual(["README.md"]);
	});
	it("fails when the README exists but was not fetched", () => {
		expect(readmePresent.evaluate(snap({}, ["README.md"])).message).toContain("could not be read");
	});
});
