/**
 * Types shared by the Worker (agent) and the React client.
 * Type-only imports from src/codex keep the client bundle free of engine code.
 */
import type { AuditSummary, CustomRule, Finding } from "../codex/types";

export type { AuditSummary, CustomRule, Finding };

export type AuditStatus = "idle" | "running" | "complete" | "error";

export interface AuditStepState {
	id: string;
	label: string;
	status: "pending" | "running" | "complete" | "error" | "skipped";
	detail?: string;
}

export interface LastAudit {
	status: AuditStatus;
	repo?: string;
	auditId?: string;
	/** Workflow instance running this audit. */
	instanceId?: string;
	score?: number;
	message?: string;
	startedAt?: string;
	finishedAt?: string;
	steps: AuditStepState[];
}

export interface CodexRuleSummary {
	id: string;
	severity: Finding["severity"];
	description: string;
	builtIn: boolean;
}

export interface AuditHistoryItem {
	id: string;
	repo: string;
	createdAt: string;
	score: number;
	failed: number;
	waived: number;
	commitSha: string | null;
	triageStatus: TriageStatus;
}

export type ScheduleCadence = "daily" | "once";

export interface ScheduleSummary {
	id: string;
	repo: string;
	cadence: ScheduleCadence;
	/** ISO time of the next run. */
	nextRunAt: string;
	cron?: string;
	/** ISO time a daily schedule cancels itself. */
	expiresAt?: string;
}

/** State synced to every connected client via setState(). Server-authoritative. */
export interface CodexState {
	customRules: CustomRule[];
	activeRepo: string | null;
	lastAudit: LastAudit;
	/** Side panel data (derived from SQLite + scheduler, refreshed on every change). */
	codex: CodexRuleSummary[];
	exceptions: CodexExceptionRecord[];
	history: AuditHistoryItem[];
	schedules: ScheduleSummary[];
}

export const INITIAL_STATE: CodexState = {
	customRules: [],
	activeRepo: null,
	lastAudit: { status: "idle", steps: [] },
	codex: [],
	exceptions: [],
	history: [],
	schedules: [],
};

export type TriageStatus = "ok" | "unavailable" | "skipped";

export interface TriageFix {
	ruleId: string;
	title: string;
	why: string;
}

export interface Triage {
	summary: string;
	topFixes: TriageFix[];
}

export interface AuditReport {
	id: string;
	repo: string;
	commitSha: string | null;
	defaultBranch: string;
	createdAt: string;
	score: number;
	summary: AuditSummary;
	findings: Finding[];
	truncated: boolean;
	triageStatus: TriageStatus;
	triage: Triage | null;
}

export interface CodexExceptionRecord {
	id: string;
	repo: string;
	ruleId: string;
	reason: string;
	createdAt: string;
	expiresAt: string;
}
