export interface RepoRef {
	owner: string;
	repo: string;
}

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * Parses `owner/repo`, `github.com/owner/repo`, `https://github.com/owner/repo(.git)(/tree/…)`
 * or `git@github.com:owner/repo.git`. Returns null for anything else.
 */
export function parseRepoRef(input: string): RepoRef | null {
	let s = input.trim().replace(/^<|>$/g, "").replace(/^`|`$/g, "");
	s = s.replace(/^git@github\.com:/i, "");
	s = s.replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, "");
	const [owner, rawRepo] = s.split(/[/?#]/);
	if (!owner || !rawRepo) return null;
	if (/[:.]/.test(owner)) return null; // another host, e.g. gitlab.com/x/y
	const repo = rawRepo.replace(/\.git$/i, "");
	if (!OWNER.test(owner) || !REPO.test(repo) || repo === "." || repo === "..") return null;
	return { owner, repo };
}

/** Finds the first GitHub repo reference in free text (used to pre-parse chat messages). */
export function findRepoRef(text: string): RepoRef | null {
	const m = /(?:https?:\/\/)?(?:www\.)?github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+/i.exec(text);
	return m ? parseRepoRef(m[0]) : null;
}

export const formatRepo = (r: RepoRef): string => `${r.owner}/${r.repo}`;

/** Canonical storage key: GitHub owner/repo names are case-insensitive. */
export const repoKey = (r: RepoRef): string => formatRepo(r).toLowerCase();
