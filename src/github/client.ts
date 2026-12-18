import { GitHubError } from "./errors";
import type { RepoRef } from "./repo-ref";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface GitHubClientOptions {
	token?: string;
	fetch?: FetchLike;
	apiBase?: string;
	rawBase?: string;
	userAgent?: string;
}

export interface RepoMeta {
	owner: string;
	repo: string;
	defaultBranch: string;
	private: boolean;
	archived: boolean;
	htmlUrl: string;
	description: string | null;
}

export interface RepoTree {
	sha: string;
	paths: string[];
	truncated: boolean;
}

export const MAX_FILE_BYTES = 100_000;

interface RepoResponse {
	name: string;
	owner: { login: string };
	default_branch: string;
	private: boolean;
	archived: boolean;
	html_url: string;
	description: string | null;
}

interface TreeResponse {
	sha: string;
	truncated: boolean;
	tree: { path: string; type: string }[];
}

const seg = (s: string) => s.split("/").map(encodeURIComponent).join("/");

/** Minimal typed GitHub client. Rate-limit aware; never throws untyped errors. */
export class GitHubClient {
	private readonly fetchFn: FetchLike;
	private readonly apiBase: string;
	private readonly rawBase: string;
	private readonly headers: Record<string, string>;

	constructor(opts: GitHubClientOptions = {}) {
		this.fetchFn = opts.fetch ?? ((input, init) => fetch(input, init));
		this.apiBase = opts.apiBase ?? "https://api.github.com";
		this.rawBase = opts.rawBase ?? "https://raw.githubusercontent.com";
		this.headers = {
			"User-Agent": opts.userAgent ?? "cf-ai-codex-concierge",
			"X-GitHub-Api-Version": "2022-11-28",
			...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
		};
	}

	async getRepo({ owner, repo }: RepoRef): Promise<RepoMeta> {
		const data = await this.json<RepoResponse>(`/repos/${seg(owner)}/${seg(repo)}`);
		if (data.private) throw new GitHubError("not-found", `${owner}/${repo} is private; only public repositories can be audited.`, 404);
		return {
			owner: data.owner.login,
			repo: data.name,
			defaultBranch: data.default_branch,
			private: data.private,
			archived: data.archived,
			htmlUrl: data.html_url,
			description: data.description,
		};
	}

	/** Resolves a branch to its head commit SHA (plain-text media type, one cheap call). */
	async getHeadSha({ owner, repo }: RepoRef, branch: string): Promise<string> {
		const url = `${this.apiBase}/repos/${seg(owner)}/${seg(repo)}/commits/${seg(branch)}`;
		const res = await this.request(url, { Accept: "application/vnd.github.sha" });
		await this.assertOk(res, url);
		const sha = (await res.text()).trim();
		if (!/^[0-9a-f]{40}$/.test(sha)) throw new GitHubError("upstream", "GitHub returned an unexpected commit SHA.", res.status);
		return sha;
	}

	/** Lists every blob at `ref` (commit SHA or branch). */
	async getTree({ owner, repo }: RepoRef, ref: string): Promise<RepoTree> {
		const data = await this.json<TreeResponse>(`/repos/${seg(owner)}/${seg(repo)}/git/trees/${seg(ref)}?recursive=1`);
		return {
			sha: data.sha,
			truncated: data.truncated,
			paths: data.tree.filter((e) => e.type === "blob").map((e) => e.path),
		};
	}

	/**
	 * Reads a file via raw.githubusercontent.com (does not consume REST API quota).
	 * Returns null if the file is missing; truncates at `maxBytes`.
	 */
	async getFile({ owner, repo }: RepoRef, ref: string, path: string, maxBytes = MAX_FILE_BYTES): Promise<string | null> {
		const url = `${this.rawBase}/${seg(owner)}/${seg(repo)}/${seg(ref)}/${seg(path)}`;
		const res = await this.request(url);
		if (res.status === 404) return null;
		await this.assertOk(res, url);
		const text = await res.text();
		return text.length > maxBytes ? text.slice(0, maxBytes) : text;
	}

	private async json<T>(path: string): Promise<T> {
		const url = `${this.apiBase}${path}`;
		const res = await this.request(url, { Accept: "application/vnd.github+json" });
		await this.assertOk(res, url);
		return (await res.json()) as T;
	}

	private async request(url: string, extra: Record<string, string> = {}): Promise<Response> {
		try {
			return await this.fetchFn(url, { headers: { ...this.headers, ...extra } });
		} catch (err) {
			throw new GitHubError("network", `Network error calling GitHub: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	private async assertOk(res: Response, url: string): Promise<void> {
		if (res.ok) return;
		const body = await res.text().catch(() => "");
		const remaining = res.headers.get("x-ratelimit-remaining");
		const reset = res.headers.get("x-ratelimit-reset");
		const resetAt = reset && /^\d+$/.test(reset) ? new Date(Number(reset) * 1000).toISOString() : undefined;

		if (res.status === 429 || (res.status === 403 && (remaining === "0" || res.headers.has("retry-after") || /rate limit/i.test(body)))) {
			throw new GitHubError("rate-limited", "GitHub API rate limit exceeded.", res.status, resetAt);
		}
		if (res.status === 401) throw new GitHubError("unauthorized", "GitHub rejected the token (401).", 401);
		if (res.status === 404) throw new GitHubError("not-found", "Repository not found (or it is private).", 404);
		if (res.status === 409 && /empty/i.test(body)) throw new GitHubError("empty-repo", "The repository is empty.", 409);
		if (res.status >= 500) throw new GitHubError("upstream", `GitHub returned ${res.status}.`, res.status);
		throw new GitHubError("request-failed", `GitHub request failed (${res.status}) for ${new URL(url).pathname}.`, res.status);
	}
}
