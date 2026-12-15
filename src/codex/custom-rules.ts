import { findFirst } from "./paths";
import { fail, noFiles, pass } from "./rules/helpers";
import { BUILT_IN_RULE_IDS, BUILT_IN_RULES } from "./rules/index";
import { type CustomRule, type Rule, SEVERITIES } from "./types";

const ID = /^[a-z0-9][a-z0-9-]{1,48}$/;
const PATH = /^(?!\/)(?!.*\.\.)[\w.\-/]{1,200}$/;

export type Validation = { ok: true; rule: CustomRule } | { ok: false; error: string };

/** Validates untrusted input (e.g. LLM tool args) before it becomes a codex rule. */
export function validateCustomRule(input: CustomRule, existing: readonly CustomRule[] = []): Validation {
	const id = input.id.trim().toLowerCase();
	if (!ID.test(id)) return { ok: false, error: "id must be 2-49 chars of lowercase letters, digits and dashes" };
	if (BUILT_IN_RULE_IDS.has(id)) return { ok: false, error: `"${id}" is a built-in rule and cannot be redefined` };
	if (existing.some((r) => r.id === id)) return { ok: false, error: `custom rule "${id}" already exists` };
	if (!SEVERITIES.includes(input.severity)) return { ok: false, error: `severity must be one of ${SEVERITIES.join(", ")}` };
	if (input.kind !== "file-exists") return { ok: false, error: 'only kind "file-exists" is supported' };
	const anyOf = [...new Set(input.anyOf.map((p) => p.trim().replace(/^\.\//, "")))].filter(Boolean);
	if (anyOf.length === 0 || anyOf.length > 10) return { ok: false, error: "anyOf needs 1-10 paths" };
	const bad = anyOf.find((p) => !PATH.test(p));
	if (bad) return { ok: false, error: `invalid path "${bad}" (relative repo paths only)` };
	const description = input.description.trim().slice(0, 200) || `One of ${anyOf.join(", ")} exists.`;
	return { ok: true, rule: { id, severity: input.severity, description, kind: "file-exists", anyOf } };
}

/** Turns stored, declarative data into an executable rule. */
export function compileCustomRule(custom: CustomRule): Rule {
	const meta = { id: custom.id, severity: custom.severity };
	return {
		...meta,
		description: custom.description,
		rationale: `Custom codex rule: ${custom.description}`,
		requiredFiles: noFiles,
		evaluate(s) {
			const found = findFirst(s.paths, custom.anyOf);
			return found ? pass(meta, `${found} found.`, [found]) : fail(meta, `None of ${custom.anyOf.join(", ")} exist.`);
		},
	};
}

/** The full codex for an audit: built-in rules from code plus custom rules from state. */
export function codexRules(custom: readonly CustomRule[] = []): Rule[] {
	return [...BUILT_IN_RULES, ...custom.filter((c) => !BUILT_IN_RULE_IDS.has(c.id)).map(compileCustomRule)];
}
