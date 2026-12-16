import { collectRequiredFiles } from "../codex/engine";
import { BUILT_IN_RULES } from "../codex/rules/index";
import type { RepoSnapshot, Rule } from "../codex/types";
import type { GitHubClient, RepoMeta, RepoTree } from "./client";
import type { RepoRef } from "./repo-ref";

const FILE_CONCURRENCY = 6;

/**
 * Size budgets. Workflow step results are capped at 1 MiB, so the tree and the
 * fetched files each stay well under that when passed between steps.
 */
export const BUDGET = {
	maxPathBytes: 700_000,
	maxFileBytes: 64_000,
	maxTotalFileBytes: 700_000,
} as const;

/** Keeps the path list under a byte budget (JSON size), flagging truncation. */
export function capPaths(paths: string[], maxBytes: number = BUDGET.maxPathBytes): { paths: string[]; truncated: boolean } {
	let used = 2;
	for (let i = 0; i < paths.length; i++) {
		used += (paths[i]?.length ?? 0) + 3; // quotes + comma
		if (used > maxBytes) return { paths: paths.slice(0, i), truncated: true };
	}
	return { paths, truncated: false };
}

export interface FetchFilesOptions {
	maxFileBytes?: number;
	maxTotalBytes?: number;
}

/**
 * Downloads only the files the rules need, a few at a time.
 * Missing files (404) and files beyond the total budget are left out;
 * the rules then report them as unreadable instead of passing silently.
 */
export async function fetchFiles(
	client: GitHubClient,
	ref: RepoRef,
	gitRef: string,
	paths: string[],
	{ maxFileBytes = BUDGET.maxFileBytes, maxTotalBytes = BUDGET.maxTotalFileBytes }: FetchFilesOptions = {},
): Promise<Record<string, string>> {
	const files: Record<string, string> = {};
	let total = 0;
	for (let i = 0; i < paths.length; i += FILE_CONCURRENCY) {
		const batch = paths.slice(i, i + FILE_CONCURRENCY);
		const contents = await Promise.all(batch.map((p) => client.getFile(ref, gitRef, p, maxFileBytes)));
		batch.forEach((p, j) => {
			const c = contents[j];
			if (c === null || c === undefined || total + c.length > maxTotalBytes) return;
			files[p] = c;
			total += c.length;
		});
	}
	return files;
}

export function assembleSnapshot(
	meta: RepoMeta,
	commitSha: string,
	tree: RepoTree,
	files: Record<string, string>,
): RepoSnapshot {
	return {
		owner: meta.owner,
		repo: meta.repo,
		defaultBranch: meta.defaultBranch,
		paths: tree.paths,
		files,
		commitSha,
		truncated: tree.truncated,
	};
}

/**
 * One-shot snapshot builder: metadata → head commit → tree → required files.
 * The audit workflow calls the same three pieces as separate durable steps.
 */
export async function buildSnapshot(
	client: GitHubClient,
	ref: RepoRef,
	rules: readonly Rule[] = BUILT_IN_RULES,
): Promise<RepoSnapshot> {
	const meta = await client.getRepo(ref);
	// Pin everything to one commit so file contents always match the tree listing.
	const commitSha = await client.getHeadSha(ref, meta.defaultBranch);
	const tree = await client.getTree(ref, commitSha);
	const needed = collectRequiredFiles(tree.paths, rules);
	const files = await fetchFiles(client, ref, commitSha, needed);
	return assembleSnapshot(meta, commitSha, tree, files);
}
