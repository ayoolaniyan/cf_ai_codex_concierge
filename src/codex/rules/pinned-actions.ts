import { isWorkflowFile, truncate } from "../paths";
import type { Rule } from "../types";
import { fail, pass } from "./helpers";

const MAX_WORKFLOWS = 25;
const MAX_EVIDENCE = 10;
const USES = /^\s*(?:-\s+)?uses:\s*(["']?)([^"'\s#]+)\1/;
const FULL_SHA = /^[0-9a-f]{40}$/;
const DOCKER_DIGEST = /@sha256:[0-9a-f]{64}$/;

export type UsesVerdict = "pinned" | "local" | "unpinned";

/**
 * Classifies one `uses:` reference.
 * - `./path` local actions are part of the repo: allowed.
 * - `docker://image` must be pinned by digest (`@sha256:<64 hex>`).
 * - `owner/repo[/path]@ref` (actions and reusable workflows) must use a 40-char commit SHA.
 */
export function classifyUses(ref: string): UsesVerdict {
	if (ref.startsWith("./")) return "local";
	if (ref.startsWith("docker://")) return DOCKER_DIGEST.test(ref) ? "pinned" : "unpinned";
	const at = ref.lastIndexOf("@");
	if (at === -1) return "unpinned";
	return FULL_SHA.test(ref.slice(at + 1)) ? "pinned" : "unpinned";
}

export interface UsesRef {
	file: string;
	line: number;
	ref: string;
}

export function extractUses(file: string, content: string): UsesRef[] {
	const refs: UsesRef[] = [];
	content.split(/\r?\n/).forEach((text, i) => {
		const m = USES.exec(text);
		if (m?.[2]) refs.push({ file, line: i + 1, ref: m[2] });
	});
	return refs;
}

export const pinnedActions: Rule = {
	id: "pinned-actions",
	severity: "high",
	description: "Every `uses:` in GitHub workflows is pinned to a full 40-character commit SHA.",
	rationale: "Tags like @v4 or @main are mutable: a compromised upstream can push code that then runs in your CI with your secrets.",
	requiredFiles: (paths) => paths.filter(isWorkflowFile).slice(0, MAX_WORKFLOWS),
	evaluate(s) {
		const workflows = s.paths.filter(isWorkflowFile).slice(0, MAX_WORKFLOWS);
		if (workflows.length === 0) return pass(pinnedActions, "No workflows to check (not applicable).");
		const unreadable = workflows.filter((w) => s.files[w] === undefined);
		const refs = workflows.flatMap((w) => extractUses(w, s.files[w] ?? ""));
		const unpinned = refs.filter((r) => classifyUses(r.ref) === "unpinned");
		if (unpinned.length > 0) {
			const evidence = unpinned.slice(0, MAX_EVIDENCE).map((r) => truncate(`${r.file}:${r.line} uses: ${r.ref}`, 200));
			return fail(pinnedActions, `${unpinned.length} of ${refs.length} action reference(s) are not pinned to a commit SHA.`, evidence);
		}
		if (unreadable.length > 0) {
			return fail(pinnedActions, `${unreadable.length} workflow file(s) could not be read, so pinning cannot be verified.`, unreadable);
		}
		return pass(pinnedActions, `All ${refs.length} action reference(s) are pinned or local.`);
	},
};
