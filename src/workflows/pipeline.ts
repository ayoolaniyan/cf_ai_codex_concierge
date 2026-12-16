import { codexRules } from "../codex/custom-rules";
import { collectRequiredFiles, evaluate } from "../codex/engine";
import type { AuditResult, CodexException, CustomRule } from "../codex/types";
import type { GitHubClient, RepoMeta } from "../github/client";
import { GitHubError } from "../github/errors";
import { repoKey } from "../github/repo-ref";
import { capPaths, fetchFiles } from "../github/snapshot";
import type { AuditProgress, AuditStepId } from "../shared/audit-steps";
import type { AuditReport, Triage, TriageStatus } from "../shared/types";
import { sanitizeTriage, type TriageInput, triageInput, withFallbackFixes } from "./triage";

/** Workflow params. Persisted by Workflows, so never put secrets here (the token comes from env). */
export interface AuditParams {
	owner: string;
	repo: string;
	auditId: string;
	/** Fixed "now" for the whole run, so retries and replays evaluate identically. */
	requestedAt: string;
	customRules: CustomRule[];
	exceptions: CodexException[];
}

/** Global type from @cloudflare/workers-types, e.g. "30 seconds" or milliseconds. */
type Duration = WorkflowSleepDuration;
export interface StepConfig {
	retries?: { limit: number; delay: Duration; backoff?: "constant" | "linear" | "exponential" };
	timeout?: Duration;
}

/** The subset of WorkflowStep the pipeline needs (lets tests run it without the Workflows runtime). */
export interface StepRunner {
	do<T>(name: AuditStepId, config: StepConfig, fn: () => Promise<T>): Promise<T>;
}

export interface PipelineDeps {
	step: StepRunner;
	progress(p: AuditProgress): Promise<void>;
	github: GitHubClient;
	triage(input: TriageInput): Promise<Triage>;
	persist(report: AuditReport): Promise<void>;
}

export type PipelineOutcome =
	| { ok: true; report: AuditReport }
	| { ok: false; step: AuditStepId; error: string; hint?: string };

export const GITHUB_STEP: StepConfig = { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "30 seconds" };
export const FILES_STEP: StepConfig = { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "60 seconds" };
export const LLM_STEP: StepConfig = { retries: { limit: 2, delay: "5 seconds", backoff: "exponential" }, timeout: "90 seconds" };
export const LOCAL_STEP: StepConfig = { retries: { limit: 1, delay: "1 second" }, timeout: "30 seconds" };
export const PERSIST_STEP: StepConfig = { retries: { limit: 3, delay: "1 second", backoff: "exponential" }, timeout: "30 seconds" };

type StepResult<T> = { ok: true; value: T } | { ok: false; error: string; hint?: string };

/**
 * Runs a GitHub call as a durable step. Final errors (404, rate limit, bad token)
 * are returned as values so Workflows does not retry them; transient ones throw and retry.
 */
function githubStep<T>(deps: PipelineDeps, id: AuditStepId, config: StepConfig, fn: () => Promise<T>): Promise<StepResult<T>> {
	return deps.step.do(id, config, async (): Promise<StepResult<T>> => {
		try {
			return { ok: true, value: await fn() };
		} catch (err) {
			if (err instanceof GitHubError && !err.retryable) return { ok: false, error: err.message, ...(err.hint ? { hint: err.hint } : {}) };
			throw err;
		}
	});
}

export async function runAuditPipeline(params: AuditParams, deps: PipelineDeps): Promise<PipelineOutcome> {
	const ref = { owner: params.owner, repo: params.repo };
	const rules = codexRules(params.customRules);
	const progress = deps.progress;

	async function fail(step: AuditStepId, r: { error: string; hint?: string }): Promise<PipelineOutcome> {
		await progress({ step, status: "error", detail: r.error });
		return { ok: false, step, error: r.error, ...(r.hint ? { hint: r.hint } : {}) };
	}

	// 1. Repository metadata
	await progress({ step: "fetch-repo-meta", status: "running" });
	const meta = await githubStep<RepoMeta>(deps, "fetch-repo-meta", GITHUB_STEP, () => deps.github.getRepo(ref));
	if (!meta.ok) return fail("fetch-repo-meta", meta);
	await progress({ step: "fetch-repo-meta", status: "complete", detail: `${meta.value.owner}/${meta.value.repo} @ ${meta.value.defaultBranch}${meta.value.archived ? " (archived)" : ""}` });

	// 2. Head commit + recursive tree (pinned to one commit, capped to fit a step result)
	await progress({ step: "fetch-tree", status: "running" });
	const tree = await githubStep(deps, "fetch-tree", GITHUB_STEP, async () => {
		const commitSha = await deps.github.getHeadSha(ref, meta.value.defaultBranch);
		const listing = await deps.github.getTree(ref, commitSha);
		const capped = capPaths(listing.paths);
		return { commitSha, paths: capped.paths, truncated: listing.truncated || capped.truncated };
	});
	if (!tree.ok) return fail("fetch-tree", tree);
	await progress({ step: "fetch-tree", status: "complete", detail: `${tree.value.paths.length.toLocaleString("en-US")} files${tree.value.truncated ? " (truncated)" : ""}` });

	// 3. Only the files the rules need
	await progress({ step: "fetch-files", status: "running" });
	const files = await githubStep(deps, "fetch-files", FILES_STEP, () =>
		fetchFiles(deps.github, ref, tree.value.commitSha, collectRequiredFiles(tree.value.paths, rules)),
	);
	if (!files.ok) return fail("fetch-files", files);
	await progress({ step: "fetch-files", status: "complete", detail: `${Object.keys(files.value).length} files read` });

	// 4. Deterministic rules: the rules decide
	await progress({ step: "evaluate-rules", status: "running" });
	const result = await deps.step.do<AuditResult>("evaluate-rules", LOCAL_STEP, async () =>
		evaluate(
			{ owner: meta.value.owner, repo: meta.value.repo, defaultBranch: meta.value.defaultBranch, paths: tree.value.paths, files: files.value },
			{ rules, exceptions: params.exceptions, now: new Date(params.requestedAt) },
		),
	);
	await progress({ step: "evaluate-rules", status: "complete", detail: `score ${result.score}/100, ${result.summary.failed} failed` });

	const report: AuditReport = {
		id: params.auditId,
		repo: repoKey({ owner: meta.value.owner, repo: meta.value.repo }),
		commitSha: tree.value.commitSha,
		defaultBranch: meta.value.defaultBranch,
		createdAt: params.requestedAt,
		score: result.score,
		summary: result.summary,
		findings: result.findings,
		truncated: tree.value.truncated,
		triageStatus: "skipped",
		triage: null,
	};

	// 5. LLM triage: the LLM explains. Failure here never loses the deterministic report.
	const failed = result.findings.filter((f) => !f.passed && !f.waived);
	const failedIds = failed.map((f) => f.ruleId);
	let triage: Triage | null = null;
	let triageStatus: TriageStatus = "skipped";
	if (failedIds.length === 0) {
		await progress({ step: "llm-triage", status: "skipped", detail: "all rules pass" });
	} else {
		await progress({ step: "llm-triage", status: "running" });
		try {
			const raw = await deps.step.do("llm-triage", LLM_STEP, () => deps.triage(triageInput(report, rules)));
			triage = withFallbackFixes(sanitizeTriage(raw, failedIds), failed, rules);
			triageStatus = triage.summary ? "ok" : "unavailable";
		} catch (err) {
			console.error("llm-triage failed after retries", err);
			triageStatus = "unavailable";
		}
		await progress(
			triageStatus === "ok"
				? { step: "llm-triage", status: "complete", detail: `${triage?.topFixes.length ?? 0} top fixes` }
				: { step: "llm-triage", status: "error", detail: "unavailable; deterministic report still saved" },
		);
	}
	const finalReport: AuditReport = { ...report, triageStatus, triage: triageStatus === "ok" ? triage : null };

	// 6. Persist via RPC to the agent (idempotent insert, so a retried step is safe)
	await progress({ step: "persist", status: "running" });
	await deps.step.do("persist", PERSIST_STEP, () => deps.persist(finalReport));
	await progress({ step: "persist", status: "complete" });

	return { ok: true, report: finalReport };
}
