import type { Finding, Severity } from "./types";

export interface DiffItem {
	ruleId: string;
	severity: Severity;
	message: string;
}

export interface FindingsDiff {
	/** Failing now (not waived), but passing, waived or absent before. */
	newFailures: DiffItem[];
	/** Failing before (not waived), passing now. */
	resolved: DiffItem[];
	/** Failing before, waived now. */
	newlyWaived: DiffItem[];
	/** Waived before, failing again now (e.g. the exception expired). */
	waiverEnded: DiffItem[];
	/** Failing in both audits. */
	stillFailing: DiffItem[];
	addedRules: string[];
	removedRules: string[];
}

const failing = (f: Finding | undefined) => !!f && !f.passed && !f.waived;
const item = (f: Finding): DiffItem => ({ ruleId: f.ruleId, severity: f.severity, message: f.message });

/** Deterministic comparison of two audits' findings (rule by rule). */
export function diffFindings(previous: readonly Finding[], current: readonly Finding[]): FindingsDiff {
	const prev = new Map(previous.map((f) => [f.ruleId, f]));
	const curr = new Map(current.map((f) => [f.ruleId, f]));
	const diff: FindingsDiff = { newFailures: [], resolved: [], newlyWaived: [], waiverEnded: [], stillFailing: [], addedRules: [], removedRules: [] };

	for (const now of current) {
		const before = prev.get(now.ruleId);
		if (!before) diff.addedRules.push(now.ruleId);
		if (failing(now) && failing(before)) diff.stillFailing.push(item(now));
		else if (failing(now) && before?.waived) diff.waiverEnded.push(item(now));
		else if (failing(now)) diff.newFailures.push(item(now));
		else if (now.waived && failing(before)) diff.newlyWaived.push(item(now));
		else if (now.passed && failing(before)) diff.resolved.push(item(now));
	}
	for (const before of previous) if (!curr.has(before.ruleId)) diff.removedRules.push(before.ruleId);
	return diff;
}
