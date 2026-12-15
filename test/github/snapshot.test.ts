import { describe, expect, it } from "vitest";
import { evaluate } from "../../src/codex/engine";
import { GitHubClient } from "../../src/github/client";
import { buildSnapshot } from "../../src/github/snapshot";
import { LONG_README, SHA, pinnedWorkflow } from "../fixtures";
import { json, mockFetch, on } from "./mock-fetch";

const FILES: Record<string, string> = {
	"README.md": LONG_README,
	".github/workflows/ci.yml": pinnedWorkflow,
	"src/index.ts": "export {}",
	"LICENSE": "MIT",
};

function githubDouble() {
	return mockFetch(
		on("api.github.com/repos/acme/demo/commits/main", () => new Response(SHA)),
		on("api.github.com/repos/acme/demo/git/trees/", () =>
			json({ sha: "tree", truncated: false, tree: Object.keys(FILES).map((path) => ({ path, type: "blob" })) }),
		),
		on("api.github.com/repos/acme/demo", () =>
			json({ name: "demo", owner: { login: "acme" }, default_branch: "main", private: false, archived: false, html_url: "", description: null }),
		),
		(url) => {
			const m = new RegExp(`raw\\.githubusercontent\\.com/acme/demo/${SHA}/(.+)$`).exec(url);
			const path = m?.[1] && decodeURIComponent(m[1]);
			return path && FILES[path] !== undefined ? new Response(FILES[path]) : undefined;
		},
	);
}

describe("buildSnapshot", () => {
	it("fetches meta → head SHA → tree → only the files the rules need, pinned to one commit", async () => {
		const { fetch, calls } = githubDouble();
		const s = await buildSnapshot(new GitHubClient({ fetch }), { owner: "acme", repo: "demo" });

		expect(s).toMatchObject({ owner: "acme", repo: "demo", defaultBranch: "main", commitSha: SHA, truncated: false });
		expect(s.paths).toEqual(Object.keys(FILES));
		expect(Object.keys(s.files).sort()).toEqual([".github/workflows/ci.yml", "README.md"]);

		const raw = calls.filter((c) => c.url.includes("raw.githubusercontent.com"));
		expect(raw.every((c) => c.url.includes(`/${SHA}/`))).toBe(true);
		// 3 REST API calls regardless of repo size (raw file reads do not count against the API quota).
		expect(calls.filter((c) => c.url.includes("api.github.com"))).toHaveLength(3);
	});

	it("produces a snapshot the engine can score end to end", async () => {
		const { fetch } = githubDouble();
		const result = evaluate(await buildSnapshot(new GitHubClient({ fetch }), { owner: "acme", repo: "demo" }));
		const failed = result.findings.filter((f) => !f.passed).map((f) => f.ruleId);
		expect(failed).toEqual(["codeowners-present", "dependabot-or-renovate", "security-policy"]);
		expect(result.score).toBe(100 - 24);
	});
});
