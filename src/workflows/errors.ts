/**
 * The workflow → agent error channel is a string (reportError / onWorkflowError).
 * We encode { error, hint } as JSON so the agent can show an actionable message.
 */
export interface AuditErrorInfo {
	error: string;
	hint?: string;
}

const PREFIX = "codex-audit-error:";

export function encodeAuditError(e: AuditErrorInfo): string {
	return PREFIX + JSON.stringify({ error: e.error, ...(e.hint ? { hint: e.hint } : {}) });
}

/** Decodes our encoded errors; anything else (e.g. retries exhausted) becomes a generic message. */
export function decodeAuditError(raw: string): AuditErrorInfo {
	if (raw.startsWith(PREFIX)) {
		try {
			const parsed = JSON.parse(raw.slice(PREFIX.length)) as Partial<AuditErrorInfo>;
			if (typeof parsed.error === "string") return { error: parsed.error, ...(typeof parsed.hint === "string" ? { hint: parsed.hint } : {}) };
		} catch {
			// fall through
		}
	}
	return {
		error: `The audit failed after retries: ${raw.slice(0, 300)}`,
		hint: "GitHub or Workers AI may be temporarily unavailable. Try again in a minute.",
	};
}
