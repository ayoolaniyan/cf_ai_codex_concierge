import type { AuditStepState, LastAudit } from "../../shared/types";

const ICON: Record<AuditStepState["status"], string> = {
	pending: "○",
	running: "◌",
	complete: "✓",
	error: "✗",
	skipped: "–",
};

const HEADLINE: Record<LastAudit["status"], (a: LastAudit) => string> = {
	idle: () => "",
	running: (a) => `Auditing ${a.repo ?? ""}…`,
	complete: (a) => `Audit of ${a.repo ?? ""} complete: score ${a.score ?? "?"}/100`,
	error: (a) => `Audit of ${a.repo ?? ""} failed`,
};

/** Live step list driven by synced agent state (onWorkflowProgress → setState). */
export function AuditProgress({ audit }: { audit: LastAudit }) {
	if (audit.status === "idle" || audit.steps.length === 0) return null;
	return (
		<section className={`audit-progress audit-${audit.status}`} aria-label="Audit progress">
			<div className="audit-progress-head">{HEADLINE[audit.status](audit)}</div>
			<ol className="steps">
				{audit.steps.map((s) => (
					<li key={s.id} className={`step step-${s.status}`}>
						<span className="step-icon" aria-hidden>
							{ICON[s.status]}
						</span>
						<span className="step-label">{s.label}</span>
						{s.detail && <span className="step-detail">{s.detail}</span>}
						<span className="sr-only">{s.status}</span>
					</li>
				))}
			</ol>
			{audit.status === "error" && audit.message && <p className="audit-error-msg">{audit.message}</p>}
		</section>
	);
}
