import { describe, expect, it } from "vitest";
import { applyProgress, failSteps, initialSteps, isAuditProgress } from "../src/shared/audit-steps";
import { capPaths } from "../src/github/snapshot";

describe("audit step state", () => {
	it("starts with six pending steps", () => {
		expect(initialSteps().map((s) => s.status)).toEqual(Array(6).fill("pending"));
	});
	it("applies progress idempotently and never regresses a finished step", () => {
		let steps = applyProgress(initialSteps(), { step: "fetch-tree", status: "running" });
		steps = applyProgress(steps, { step: "fetch-tree", status: "complete", detail: "10 files" });
		const again = applyProgress(steps, { step: "fetch-tree", status: "running" }); // replayed event
		expect(again.find((s) => s.id === "fetch-tree")).toMatchObject({ status: "complete", detail: "10 files" });
	});
	it("marks the running step as failed", () => {
		const steps = applyProgress(initialSteps(), { step: "fetch-files", status: "running" });
		expect(failSteps(steps, "boom").find((s) => s.id === "fetch-files")).toMatchObject({ status: "error", detail: "boom" });
	});
	it("falls back to the first pending step when nothing is running", () => {
		expect(failSteps(initialSteps(), "boom")[0]).toMatchObject({ status: "error" });
	});
	it("validates progress payloads", () => {
		expect(isAuditProgress({ step: "persist", status: "complete" })).toBe(true);
		expect(isAuditProgress({ step: "unknown", status: "complete" })).toBe(false);
		expect(isAuditProgress(null)).toBe(false);
	});
});

describe("capPaths", () => {
	it("keeps the tree under the byte budget and flags truncation", () => {
		const paths = Array.from({ length: 1000 }, (_, i) => `src/module-${i}/index.ts`);
		const capped = capPaths(paths, 5_000);
		expect(JSON.stringify(capped.paths).length).toBeLessThanOrEqual(5_000);
		expect(capped.truncated).toBe(true);
		expect(capPaths(paths.slice(0, 3), 5_000)).toEqual({ paths: paths.slice(0, 3), truncated: false });
	});
});
