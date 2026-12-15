import { describe, expect, it } from "vitest";
import { GitHubClient } from "../../src/github/client";
import { GitHubError } from "../../src/github/errors";
import { SHA } from "../fixtures";
import { json, mockFetch, on } from "./mock-fetch";

const REF = { owner: "acme", repo: "demo" };
const repoBody = {
	name: "demo",
	owner: { login: "acme" },
	default_branch: "main",
	private: false,
	archived: false,
	html_url: "https://github.com/acme/demo",
	description: null,
};

async function caught(p: Promise<unknown>): Promise<GitHubError> {
	try {
		await p;
	} catch (e) {
		if (e instanceof GitHubError) return e;
		throw e;
	}
	throw new Error("expected a GitHubError");
}

describe("GitHubClient", () => {
	it("maps repo metadata and sends auth + UA headers", async () => {
		const { fetch, calls } = mockFetch(on("/repos/acme/demo", () => json(repoBody)));
		const meta = await new GitHubClient({ fetch, token: "t0k" }).getRepo(REF);
		expect(meta).toMatchObject({ owner: "acme", repo: "demo", defaultBranch: "main" });
		expect(calls[0]?.headers).toMatchObject({ Authorization: "Bearer t0k", "User-Agent": "cf-ai-codex-concierge" });
	});

	it("omits Authorization without a token", async () => {
		const { fetch, calls } = mockFetch(on("/repos/acme/demo", () => json(repoBody)));
		await new GitHubClient({ fetch }).getRepo(REF);
		expect(calls[0]?.headers.Authorization).toBeUndefined();
	});

	it("refuses private repositories", async () => {
		const { fetch } = mockFetch(on("/repos/acme/demo", () => json({ ...repoBody, private: true })));
		expect((await caught(new GitHubClient({ fetch }).getRepo(REF))).kind).toBe("not-found");
	});

	it("resolves the head commit SHA", async () => {
		const { fetch, calls } = mockFetch(on("/commits/main", () => new Response(`${SHA}\n`)));
		expect(await new GitHubClient({ fetch }).getHeadSha(REF, "main")).toBe(SHA);
		expect(calls[0]?.headers.Accept).toBe("application/vnd.github.sha");
	});

	it("keeps only blobs from the recursive tree", async () => {
		const { fetch, calls } = mockFetch(
			on("/git/trees/", () =>
				json({ sha: "t", truncated: false, tree: [{ path: "src", type: "tree" }, { path: "src/a.ts", type: "blob" }, { path: "lib", type: "commit" }] }),
			),
		);
		const tree = await new GitHubClient({ fetch }).getTree(REF, SHA);
		expect(tree.paths).toEqual(["src/a.ts"]);
		expect(calls[0]?.url).toBe(`https://api.github.com/repos/acme/demo/git/trees/${SHA}?recursive=1`);
	});

	it("reads files from raw.githubusercontent.com, URL-encoding segments, and truncates", async () => {
		const { fetch, calls } = mockFetch(on("raw.githubusercontent.com", () => new Response("x".repeat(50))));
		const text = await new GitHubClient({ fetch }).getFile(REF, SHA, "docs/my file.md", 10);
		expect(text).toBe("x".repeat(10));
		expect(calls[0]?.url).toBe(`https://raw.githubusercontent.com/acme/demo/${SHA}/docs/my%20file.md`);
	});

	it("returns null for a missing file", async () => {
		const { fetch } = mockFetch();
		expect(await new GitHubClient({ fetch }).getFile(REF, SHA, "nope")).toBeNull();
	});

	describe("errors", () => {
		const client = (res: () => Response) => new GitHubClient({ fetch: mockFetch(on("/repos/", res)).fetch });

		it("404 → not-found (final)", async () => {
			const e = await caught(client(() => json({ message: "Not Found" }, 404)).getRepo(REF));
			expect(e).toMatchObject({ kind: "not-found", status: 404, retryable: false });
		});

		it("403 with remaining=0 → rate-limited with reset time and token hint", async () => {
			const e = await caught(
				client(() => json({ message: "API rate limit exceeded" }, 403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1765800000" })).getRepo(REF),
			);
			expect(e.kind).toBe("rate-limited");
			expect(e.resetAt).toBe(new Date(1765800000 * 1000).toISOString());
			expect(e.hint).toContain("GITHUB_TOKEN");
			expect(e.retryable).toBe(false);
		});

		it("429 → rate-limited (secondary limit)", async () => {
			expect((await caught(client(() => json({}, 429, { "retry-after": "60" })).getRepo(REF))).kind).toBe("rate-limited");
		});

		it("plain 403 is not mistaken for rate limiting", async () => {
			const e = await caught(client(() => json({ message: "Resource not accessible" }, 403)).getRepo(REF));
			expect(e).toMatchObject({ kind: "request-failed", retryable: false });
		});

		it("401 → unauthorized", async () => {
			expect((await caught(client(() => json({}, 401)).getRepo(REF))).kind).toBe("unauthorized");
		});

		it("409 empty repository → empty-repo", async () => {
			const e = await caught(client(() => json({ message: "Git Repository is empty." }, 409)).getTree(REF, "main"));
			expect(e.kind).toBe("empty-repo");
		});

		it("5xx → upstream (retryable)", async () => {
			expect(await caught(client(() => json({}, 502)).getRepo(REF))).toMatchObject({ kind: "upstream", retryable: true });
		});

		it("thrown fetch → network (retryable)", async () => {
			const c = new GitHubClient({ fetch: async () => Promise.reject(new TypeError("socket hang up")) });
			expect(await caught(c.getRepo(REF))).toMatchObject({ kind: "network", retryable: true });
		});
	});
});
