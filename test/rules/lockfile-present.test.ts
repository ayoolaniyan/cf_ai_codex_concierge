import { describe, expect, it } from "vitest";
import { lockfilePresent } from "../../src/codex/rules/lockfile-present";
import { snap } from "../fixtures";

describe("lockfile-present", () => {
	it.each(["package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "bun.lockb"])("passes with package.json + %s", (lock) => {
		expect(lockfilePresent.evaluate(snap({}, ["package.json", lock])).passed).toBe(true);
	});
	it("fails for package.json without a lockfile", () => {
		const f = lockfilePresent.evaluate(snap({}, ["package.json"]));
		expect(f).toMatchObject({ passed: false, severity: "medium", evidence: ["package.json"] });
	});
	it("is not applicable without a root package.json", () => {
		const f = lockfilePresent.evaluate(snap({}, ["go.mod", "web/package.json"]));
		expect(f.passed).toBe(true);
		expect(f.message).toContain("not applicable");
	});
});
