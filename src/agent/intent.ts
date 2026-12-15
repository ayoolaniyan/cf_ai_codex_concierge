import { findRepoRef, type RepoRef } from "../github/repo-ref";

/**
 * Deterministic guard for Llama 3.3's sometimes-unreliable tool calling:
 * "audit github.com/o/r" always forces the startAudit tool on the first step.
 */
export function detectAuditIntent(text: string): RepoRef | null {
	if (!/\b(re-?)?audit|\bscan\b|\bcheck\b/i.test(text)) return null;
	if (/\b(every|daily|each day|weekly|schedule)\b/i.test(text)) return null; // scheduling, not a one-off audit
	return findRepoRef(text);
}

/** Text of the last user message in an AI SDK UI message list. */
export function lastUserText(messages: readonly { role: string; parts: readonly { type: string; text?: string }[] }[]): string {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m?.role === "user") return m.parts.map((p) => (p.type === "text" ? (p.text ?? "") : "")).join(" ");
	}
	return "";
}
