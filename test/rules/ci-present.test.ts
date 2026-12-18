import { describe, expect, it } from "vitest";
import { ciPresent } from "../../src/codex/rules/ci-present";
import { snap } from "../fixtures";

describe("ci-present", () => {
	it.each([".github/workflows/ci.yml", ".github/workflows/release.yaml"])("passes with %s", (p) => {
		expect(ciPresent.evaluate(snap({}, [p])).passed).toBe(true);
	});
	it("fails without workflows", () => {
		expect(ciPresent.evaluate(snap({}, ["README.md"]))).toMatchObject({ passed: false, severity: "high" });
	});
	it("ignores non-YAML files and nested directories", () => {
		const s = snap({}, [".github/workflows/README.md", ".github/workflows/sub/ci.yml", ".gitlab-ci.yml"]);
		expect(ciPresent.evaluate(s).passed).toBe(false);
	});
});
