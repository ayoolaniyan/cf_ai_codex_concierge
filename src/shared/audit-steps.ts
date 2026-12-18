import type { AuditStepState } from "./types";

/** The durable steps of AuditWorkflow, in order. Ids double as Workflow step names. */
export const AUDIT_STEPS = [
	{ id: "fetch-repo-meta", label: "Fetch metadata" },
	{ id: "fetch-tree", label: "Fetch file tree" },
	{ id: "fetch-files", label: "Fetch files" },
	{ id: "evaluate-rules", label: "Run rules" },
	{ id: "llm-triage", label: "LLM triage" },
	{ id: "persist", label: "Save report" },
] as const;

export type AuditStepId = (typeof AUDIT_STEPS)[number]["id"];

/** Progress payload sent by the workflow via reportProgress(). */
export interface AuditProgress {
	step: AuditStepId;
	status: AuditStepState["status"];
	detail?: string;
}

export function initialSteps(): AuditStepState[] {
	return AUDIT_STEPS.map((s) => ({ id: s.id, label: s.label, status: "pending" }));
}

export function isAuditProgress(v: unknown): v is AuditProgress {
	if (typeof v !== "object" || v === null) return false;
	const p = v as Record<string, unknown>;
	return AUDIT_STEPS.some((s) => s.id === p.step) && typeof p.status === "string";
}

/**
 * Applies one progress event. Idempotent (reportProgress may repeat on retry)
 * and never moves a finished step back to running.
 */
export function applyProgress(steps: AuditStepState[], p: AuditProgress): AuditStepState[] {
	return steps.map((s) => {
		if (s.id !== p.step) return s;
		const finished = s.status === "complete" || s.status === "skipped" || s.status === "error";
		if (finished && p.status === "running") return s;
		return { ...s, status: p.status, ...(p.detail !== undefined ? { detail: p.detail } : {}) };
	});
}

/** On failure: mark the running step (or the first pending one) as errored. */
export function failSteps(steps: AuditStepState[], detail: string): AuditStepState[] {
	const idx = steps.findIndex((s) => s.status === "running");
	const target = idx !== -1 ? idx : steps.findIndex((s) => s.status === "pending");
	return steps.map((s, i) => (i === target ? { ...s, status: "error", detail } : s));
}
