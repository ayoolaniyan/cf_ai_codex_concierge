import { codexRules } from "../codex/custom-rules";
import { evaluate } from "../codex/engine";
import type { CodexException, CustomRule } from "../codex/types";
import { GitHubClient } from "../github/client";
import { GitHubError } from "../github/errors";
import { type RepoRef, repoKey } from "../github/repo-ref";
import { buildSnapshot } from "../github/snapshot";
import type { AuditReport } from "../shared/types";

export interface AuditInput {
	ref: RepoRef;
	customRules: readonly CustomRule[];
	exceptions: readonly CodexException[];
	githubToken?: string;
	now?: Date;
}

/**
 * Phase 2: runs a full audit inline (snapshot → deterministic rules).
 * Phase 3 splits the same pieces into durable Workflow steps.
 */
export async function runAudit(input: AuditInput): Promise<AuditReport> {
	const now = input.now ?? new Date();
	const client = new GitHubClient({ token: input.githubToken });
	const rules = codexRules(input.customRules);
	const snapshot = await buildSnapshot(client, input.ref, rules);
	const result = evaluate(snapshot, { rules, exceptions: input.exceptions, now });
	return {
		id: crypto.randomUUID(),
		repo: repoKey({ owner: snapshot.owner, repo: snapshot.repo }),
		commitSha: snapshot.commitSha ?? null,
		defaultBranch: snapshot.defaultBranch,
		createdAt: now.toISOString(),
		score: result.score,
		summary: result.summary,
		findings: result.findings,
		truncated: snapshot.truncated ?? false,
		triageStatus: "skipped",
		triage: null,
	};
}

/** User-facing description of any audit failure. */
export function describeAuditError(err: unknown): { error: string; hint?: string } {
	if (err instanceof GitHubError) return { error: err.message, ...(err.hint ? { hint: err.hint } : {}) };
	return { error: err instanceof Error ? err.message : String(err) };
}
