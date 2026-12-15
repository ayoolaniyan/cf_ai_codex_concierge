import { describe, expect, it } from "vitest";
import { dependabotOrRenovate } from "../../src/codex/rules/dependabot-or-renovate";
import { snap } from "../fixtures";

describe("dependabot-or-renovate", () => {
	it.each([".github/dependabot.yml", ".github/dependabot.yaml", "renovate.json", ".renovaterc.json", ".github/renovate.json5"])(
		"passes with %s",
		(p) => {
			expect(dependabotOrRenovate.evaluate(snap({}, [p])).passed).toBe(true);
		},
	);
	it("fails without update automation", () => {
		expect(dependabotOrRenovate.evaluate(snap({}, ["dependabot.yml"]))).toMatchObject({ passed: false, severity: "medium" });
	});
});
