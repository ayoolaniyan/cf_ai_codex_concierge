import type { RepoSnapshot } from "../src/codex/types";

export const SHA = "8e5e7e5ab8b370d6c329ec480221332ada57f0ab";
export const LONG_README = `# Demo\n\n${"This project does useful things. ".repeat(20)}`;

/**
 * Builds a snapshot from file contents plus extra paths that exist in the tree
 * but whose contents were not fetched.
 */
export function snap(files: Record<string, string> = {}, extraPaths: string[] = []): RepoSnapshot {
	return {
		owner: "acme",
		repo: "demo",
		defaultBranch: "main",
		paths: [...new Set([...Object.keys(files), ...extraPaths])],
		files,
	};
}

export const pinnedWorkflow = `name: CI
on: [push]
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@${SHA} # v4
      - uses: ./.github/actions/setup
      - run: npm test
`;

/** A repo that satisfies every built-in rule. */
export function compliantSnapshot(): RepoSnapshot {
	return snap(
		{
			"README.md": LONG_README,
			".github/workflows/ci.yml": pinnedWorkflow,
			Dockerfile: "FROM node:22 AS build\nRUN npm ci\nFROM node:22-slim\nUSER node\nCMD [\"node\", \"server.js\"]\n",
		},
		["LICENSE", ".github/CODEOWNERS", ".github/dependabot.yml", "package.json", "package-lock.json", "SECURITY.md", "src/index.ts"],
	);
}
