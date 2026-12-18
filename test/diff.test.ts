import { describe, expect, it } from "vitest";
import { diffForModel, diffMarkdown } from "../src/agent/report-view";
import { diffFindings } from "../src/codex/diff";
import type { Finding } from "../src/codex/types";
import { reportFor } from "./agent/fake-host";

const f = (ruleId: string, passed: boolean, waived = false): Finding => ({
	ruleId,
	severity: "medium",
	passed,
	message: `${ruleId} ${passed ? "ok" : "bad"}`,
	...(waived ? { waived: { reason: "r", expiresAt: "2027-01-01" } } : {}),
});

describe("diffFindings", () => {
	it("classifies every status transition", () => {
		const prev = [f("a", true), f("b", false), f("c", false), f("d", false, true), f("e", false), f("gone", true)];
		const curr = [f("a", false), f("b", true), f("c", false, true), f("d", false), f("e", false), f("new", false)];
		const d = diffFindings(prev, curr);
		expect(d.newFailures.map((x) => x.ruleId)).toEqual(["a", "new"]);
		expect(d.resolved.map((x) => x.ruleId)).toEqual(["b"]);
		expect(d.newlyWaived.map((x) => x.ruleId)).toEqual(["c"]);
		expect(d.waiverEnded.map((x) => x.ruleId)).toEqual(["d"]);
		expect(d.stillFailing.map((x) => x.ruleId)).toEqual(["e"]);
		expect(d.addedRules).toEqual(["new"]);
		expect(d.removedRules).toEqual(["gone"]);
	});
	it("reports nothing for identical audits", () => {
		const same = [f("a", true), f("b", false)];
		const d = diffFindings(same, same);
		expect([d.newFailures, d.resolved, d.newlyWaived, d.waiverEnded]).toEqual([[], [], [], []]);
	});
});

describe("diff views", () => {
	const previous = { ...reportFor("acme/demo", (s) => (s.paths = s.paths.filter((p) => p !== "SECURITY.md"))), id: "a0", createdAt: "2026-12-15T08:00:00.000Z" };
	const current = { ...reportFor("acme/demo"), id: "a1", commitSha: "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };

	it("gives the model the score delta and resolved rules", () => {
		const v = diffForModel(previous, current);
		expect(v).toMatchObject({ scoreDelta: 8, commitChanged: true, resolved: [{ ruleId: "security-policy" }], newFailures: [] });
	});
	it("renders deterministic markdown", () => {
		const md = diffMarkdown(previous, current);
		expect(md).toContain("score 92 → 100 (+8)");
		expect(md).toContain("Resolved: `security-policy`");
	});
});
