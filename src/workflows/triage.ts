import { generateText, type LanguageModel, Output } from "ai";
import { z } from "zod";
import { type Finding, type Rule, SEVERITIES } from "../codex/types";
import { reportForModel } from "../agent/report-view";
import type { AuditReport, Triage } from "../shared/types";

export const triageSchema = z.object({
	summary: z.string().describe("2-3 sentence plain-language summary of the repo's compliance"),
	topFixes: z
		.array(
			z.object({
				ruleId: z.string().describe("Id of a FAILED rule from the input"),
				title: z.string().describe("Short imperative fix, e.g. 'Pin actions to commit SHAs'"),
				why: z.string().describe("One sentence on why it matters"),
			}),
		)
		.describe("Up to 3 most important fixes, most important first"),
});

const TRIAGE_SYSTEM = `You triage the results of a deterministic policy-as-code audit.
The rules already decided pass/fail; you only explain and prioritize.
Use ONLY the findings in the input JSON. Never invent findings, rule ids, files or numbers.
Pick at most 3 fixes from the "failed" list, ordered by risk (critical > high > medium > low), and cite each by its exact ruleId.
Respond with JSON matching the schema.`;

export type TriageInput = ReturnType<typeof reportForModel>;

export function triageInput(report: AuditReport, rules: readonly Rule[]): TriageInput {
	const { triage: _ignored, ...view } = reportForModel(report, rules);
	return view;
}

/** Calls the model for a structured triage. Throws on model or schema failure. */
export async function generateTriage(model: LanguageModel, input: TriageInput): Promise<Triage> {
	const { output } = await generateText({
		model,
		instructions: TRIAGE_SYSTEM,
		prompt: JSON.stringify(input),
		output: Output.object({ schema: triageSchema }),
		maxOutputTokens: 800,
		temperature: 0.2,
	});
	return output;
}

/**
 * Guardrail: keep only fixes that cite a rule which actually failed, dedupe,
 * cap at 3, and bound string sizes. The LLM can rank and phrase, never add findings.
 */
export function sanitizeTriage(triage: Triage, failedRuleIds: readonly string[]): Triage {
	const allowed = new Set(failedRuleIds);
	const seen = new Set<string>();
	const topFixes = triage.topFixes
		.map((f) => ({ ...f, ruleId: f.ruleId.trim().replace(/^`|`$/g, "") }))
		.filter((f) => allowed.has(f.ruleId) && !seen.has(f.ruleId) && seen.add(f.ruleId))
		.slice(0, 3)
		.map((f) => ({ ruleId: f.ruleId, title: f.title.trim().slice(0, 120), why: f.why.trim().slice(0, 300) }));
	// Llama sometimes starts with stray punctuation (": The audit…").
	const summary = triage.summary.trim().replace(/^[\s:;,.\-–—]+/, "").slice(0, 800);
	return { summary, topFixes };
}

/**
 * If the LLM's fixes were all filtered out, rank failed findings deterministically
 * (severity, then codex order) so the report always has a top-3.
 */
export function withFallbackFixes(triage: Triage, failed: readonly Finding[], rules: readonly Rule[]): Triage {
	if (triage.topFixes.length > 0) return triage;
	const meta = new Map(rules.map((r) => [r.id, r]));
	const topFixes = [...failed]
		.sort((a, b) => SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity))
		.slice(0, 3)
		.map((f) => ({ ruleId: f.ruleId, title: meta.get(f.ruleId)?.description ?? f.message, why: meta.get(f.ruleId)?.rationale ?? f.message }));
	return { ...triage, topFixes };
}
