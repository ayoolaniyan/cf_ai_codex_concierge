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

export type StepOverride =
	| { toolChoice: { type: "tool"; toolName: "startAudit" } }
	| { toolChoice: "none"; activeTools: []; instructions: string }
	| undefined;

/** Appended on the answer step: with tools off, Llama otherwise echoes the tool call as JSON text. */
export const ANSWER_STEP_INSTRUCTIONS = `

## Now answer
The tool has already run and its result is in the conversation above. Do not call tools and do not output JSON or function-call syntax.
Write your reply to the user in plain markdown, based only on that tool result. If it contains "error", explain it and any "hint" in one or two sentences.`;

/**
 * Per-step tool policy for Llama 3.3, which tends to repeat the same tool call
 * until the step limit and never answer:
 *  - step 0 of a clear audit request: force startAudit;
 *  - after any step that called tools: tools off, explicit "answer now" instructions.
 * Every demo story needs exactly one tool round per turn.
 */
export function stepPolicy(stepNumber: number, previousStepToolCalls: number, forceAudit: boolean, instructions: string): StepOverride {
	if (stepNumber === 0 && forceAudit) return { toolChoice: { type: "tool", toolName: "startAudit" } };
	// activeTools: [] keeps tool definitions out of the request entirely; toolChoice "none" alone does not.
	if (previousStepToolCalls > 0) return { toolChoice: "none", activeTools: [], instructions: instructions + ANSWER_STEP_INSTRUCTIONS };
	return undefined;
}
