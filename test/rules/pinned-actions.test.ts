import { describe, expect, it } from "vitest";
import { classifyUses, extractUses, pinnedActions } from "../../src/codex/rules/pinned-actions";
import { SHA, pinnedWorkflow, snap } from "../fixtures";

const DIGEST = `sha256:${"a".repeat(64)}`;

describe("pinned-actions: classifyUses", () => {
	it.each([
		[`actions/checkout@${SHA}`, "pinned"],
		["actions/checkout@v4", "unpinned"],
		["actions/checkout@v4.1.1", "unpinned"],
		["actions/checkout@main", "unpinned"],
		["actions/checkout", "unpinned"],
		[`actions/checkout@${SHA.slice(0, 7)}`, "unpinned"], // short SHA
		[`actions/checkout@${SHA.toUpperCase()}`, "unpinned"], // git SHAs are lowercase hex
		[`github/codeql-action/init@${SHA}`, "pinned"], // action in a subdirectory
		[`acme/shared/.github/workflows/build.yml@${SHA}`, "pinned"], // reusable workflow
		["acme/shared/.github/workflows/build.yml@main", "unpinned"],
		["./.github/actions/setup", "local"],
		["docker://alpine:3.20", "unpinned"],
		[`docker://alpine@${DIGEST}`, "pinned"],
		[`docker://ghcr.io/acme/tool:1.0@${DIGEST}`, "pinned"],
	])("%s → %s", (ref, verdict) => {
		expect(classifyUses(ref)).toBe(verdict);
	});
});

describe("pinned-actions: extractUses", () => {
	it("finds step and job-level uses, quoted or not, ignoring comments", () => {
		const yml = [
			"jobs:",
			"  reuse:",
			"    uses: acme/shared/.github/workflows/build.yml@main",
			"  build:",
			"    steps:",
			`      - uses: "actions/checkout@${SHA}" # v4`,
			"      - name: Node",
			"        uses: 'actions/setup-node@v4'",
			"      # - uses: actions/cache@v3",
			"      - run: echo 'uses: not-a-ref@v1'",
		].join("\n");
		expect(extractUses("ci.yml", yml).map((u) => [u.line, u.ref])).toEqual([
			[3, "acme/shared/.github/workflows/build.yml@main"],
			[6, `actions/checkout@${SHA}`],
			[8, "actions/setup-node@v4"],
		]);
	});
});

describe("pinned-actions rule", () => {
	it("passes when every action is SHA-pinned or local", () => {
		expect(pinnedActions.evaluate(snap({ ".github/workflows/ci.yml": pinnedWorkflow })).passed).toBe(true);
	});
	it("fails with file:line evidence for tags and branches", () => {
		const f = pinnedActions.evaluate(
			snap({
				".github/workflows/ci.yml": pinnedWorkflow,
				".github/workflows/release.yml": "steps:\n  - uses: actions/checkout@v4\n  - uses: softprops/action-gh-release@master\n",
			}),
		);
		expect(f).toMatchObject({ passed: false, severity: "high" });
		expect(f.message).toContain("2 of 4");
		expect(f.evidence).toEqual([
			".github/workflows/release.yml:2 uses: actions/checkout@v4",
			".github/workflows/release.yml:3 uses: softprops/action-gh-release@master",
		]);
	});
	it("fails for an unpinned docker:// action", () => {
		expect(pinnedActions.evaluate(snap({ ".github/workflows/a.yml": "- uses: docker://node:22\n" })).passed).toBe(false);
	});
	it("is not applicable without workflows", () => {
		const f = pinnedActions.evaluate(snap({}, ["README.md"]));
		expect(f.passed).toBe(true);
		expect(f.message).toContain("not applicable");
	});
	it("fails when a workflow could not be read", () => {
		expect(pinnedActions.evaluate(snap({}, [".github/workflows/ci.yml"])).passed).toBe(false);
	});
	it("requests workflow contents only", () => {
		expect(pinnedActions.requiredFiles(["README.md", ".github/workflows/ci.yml"])).toEqual([".github/workflows/ci.yml"]);
	});
});
