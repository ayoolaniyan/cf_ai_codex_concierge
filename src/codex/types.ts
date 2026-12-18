/**
 * Core codex types. This module (and everything under src/codex) is pure
 * TypeScript with no Cloudflare or network dependencies: rules decide, the LLM
 * only explains.
 */

export const SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];

/** Points deducted from 100 for each failed, non-waived finding. */
export const SEVERITY_WEIGHT: Record<Severity, number> = {
	critical: 25,
	high: 15,
	medium: 8,
	low: 3,
};

export interface RepoSnapshot {
	owner: string;
	repo: string;
	defaultBranch: string;
	/** Every blob path in the repo tree (no directories). */
	paths: string[];
	/** Contents of the subset of files the rules asked for. */
	files: Record<string, string>;
	/** Commit SHA the tree was read at, when known. */
	commitSha?: string;
	/** True when GitHub truncated the recursive tree listing. */
	truncated?: boolean;
}

export interface Waiver {
	reason: string;
	expiresAt: string;
}

export interface Finding {
	ruleId: string;
	severity: Severity;
	passed: boolean;
	message: string;
	evidence?: string[];
	waived?: Waiver;
}

export interface Rule {
	id: string;
	severity: Severity;
	description: string;
	/** One sentence on why the rule exists; grounds the LLM's explanation. */
	rationale: string;
	/** Paths (from the tree) whose contents evaluate() needs. */
	requiredFiles(paths: string[]): string[];
	evaluate(s: RepoSnapshot): Finding;
}

/** An approved exception, as passed to the engine. */
export interface CodexException {
	ruleId: string;
	reason: string;
	/** ISO-8601 timestamp; the exception is ignored at or after this instant. */
	expiresAt: string;
}

/** Declarative custom rule stored in agent state (no code from the LLM). */
export interface CustomRule {
	id: string;
	severity: Severity;
	description: string;
	kind: "file-exists";
	/** Passes if any of these paths exists (case-insensitive, exact path). */
	anyOf: string[];
}

export interface AuditSummary {
	total: number;
	passed: number;
	failed: number;
	waived: number;
	/** Failed, non-waived findings per severity. */
	failedBySeverity: Record<Severity, number>;
}

export interface AuditResult {
	score: number;
	findings: Finding[];
	summary: AuditSummary;
}
