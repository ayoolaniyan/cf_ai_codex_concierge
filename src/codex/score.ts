import { type Finding, SEVERITY_WEIGHT } from "./types";

/** 100 minus weighted failures (critical 25, high 15, medium 8, low 3), floored at 0. Waived findings are free. */
export function computeScore(findings: readonly Finding[]): number {
	const penalty = findings
		.filter((f) => !f.passed && !f.waived)
		.reduce((sum, f) => sum + SEVERITY_WEIGHT[f.severity], 0);
	return Math.max(0, 100 - penalty);
}
