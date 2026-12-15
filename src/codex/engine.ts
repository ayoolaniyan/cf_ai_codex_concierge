import { truncate } from "./paths";
import { BUILT_IN_RULES } from "./rules/index";
import { computeScore } from "./score";
import {
	type AuditResult,
	type AuditSummary,
	type CodexException,
	type Finding,
	type RepoSnapshot,
	type Rule,
	SEVERITIES,
	type Severity,
} from "./types";

export const MAX_REQUIRED_FILES = 40;
const MAX_EVIDENCE_ITEMS = 20;
const MAX_EVIDENCE_CHARS = 300;

export interface EvaluateOptions {
	rules?: readonly Rule[];
	/** Approved exceptions for this repo; expired ones are ignored. */
	exceptions?: readonly CodexException[];
	now?: Date;
}

/** Union of files the rules need, deduplicated and capped. */
export function collectRequiredFiles(paths: string[], rules: readonly Rule[] = BUILT_IN_RULES): string[] {
	const known = new Set(paths);
	const wanted = new Set<string>();
	for (const rule of rules) {
		for (const p of rule.requiredFiles(paths)) if (known.has(p)) wanted.add(p);
	}
	return [...wanted].slice(0, MAX_REQUIRED_FILES);
}

export function activeExceptions(exceptions: readonly CodexException[], now: Date): Map<string, CodexException> {
	const active = new Map<string, CodexException>();
	for (const e of exceptions) {
		const expires = Date.parse(e.expiresAt);
		if (Number.isNaN(expires) || expires <= now.getTime()) continue;
		const current = active.get(e.ruleId);
		// Keep the longest-lived exception per rule.
		if (!current || Date.parse(current.expiresAt) < expires) active.set(e.ruleId, e);
	}
	return active;
}

function runRule(rule: Rule, snapshot: RepoSnapshot): Finding {
	try {
		return rule.evaluate(snapshot);
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		return {
			ruleId: rule.id,
			severity: rule.severity,
			passed: false,
			message: `Rule could not be evaluated: ${truncate(reason, 200)}`,
		};
	}
}

function capEvidence(f: Finding): Finding {
	if (!f.evidence) return f;
	return { ...f, evidence: f.evidence.slice(0, MAX_EVIDENCE_ITEMS).map((e) => truncate(e, MAX_EVIDENCE_CHARS)) };
}

export function summarize(findings: readonly Finding[]): AuditSummary {
	const failedBySeverity = Object.fromEntries(SEVERITIES.map((s) => [s, 0])) as Record<Severity, number>;
	let passed = 0;
	let waived = 0;
	for (const f of findings) {
		if (f.passed) passed++;
		else if (f.waived) waived++;
		else failedBySeverity[f.severity]++;
	}
	return { total: findings.length, passed, waived, failed: findings.length - passed - waived, failedBySeverity };
}

/** Runs every rule deterministically, applies active exceptions, and scores the result. */
export function evaluate(snapshot: RepoSnapshot, options: EvaluateOptions = {}): AuditResult {
	const rules = options.rules ?? BUILT_IN_RULES;
	const exceptions = activeExceptions(options.exceptions ?? [], options.now ?? new Date());

	const findings = rules.map((rule) => {
		const finding = capEvidence(runRule(rule, snapshot));
		const exception = exceptions.get(finding.ruleId);
		if (finding.passed || !exception) return finding;
		return { ...finding, waived: { reason: exception.reason, expiresAt: exception.expiresAt } };
	});

	return { score: computeScore(findings), findings, summary: summarize(findings) };
}
