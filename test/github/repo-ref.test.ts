import { describe, expect, it } from "vitest";
import { findRepoRef, parseRepoRef } from "../../src/github/repo-ref";

describe("parseRepoRef", () => {
	it.each([
		"cloudflare/agents",
		"github.com/cloudflare/agents",
		"https://github.com/cloudflare/agents",
		"https://www.github.com/cloudflare/agents/",
		"https://github.com/cloudflare/agents.git",
		"https://github.com/cloudflare/agents/tree/main/packages",
		"git@github.com:cloudflare/agents.git",
		"<https://github.com/cloudflare/agents>",
		"`cloudflare/agents`",
	])("parses %s", (input) => {
		expect(parseRepoRef(input)).toEqual({ owner: "cloudflare", repo: "agents" });
	});
	it("keeps dots and underscores in repo names", () => {
		expect(parseRepoRef("acme/my_repo.js")).toEqual({ owner: "acme", repo: "my_repo.js" });
	});
	it.each(["", "cloudflare", "gitlab.com/a/b", "https://gitlab.com/a/b", "-bad/repo", "owner/..", "a b/c", "owner/re po"])(
		"rejects %j",
		(input) => {
			expect(parseRepoRef(input)).toBeNull();
		},
	);
});

describe("findRepoRef", () => {
	it("finds a GitHub URL in free text", () => {
		expect(findRepoRef("Please audit github.com/cloudflare/workers-sdk, thanks!")).toEqual({ owner: "cloudflare", repo: "workers-sdk" });
	});
	it("returns null when there is no GitHub URL", () => {
		expect(findRepoRef("audit my repo")).toBeNull();
	});
});
