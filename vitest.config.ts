import { defineConfig } from "vitest/config";

// Phase 1: the codex engine and GitHub client are pure TS, so they run on plain Node.
// Workers-runtime integration tests (agent + workflow) are added as a separate project in Phase 5.
export default defineConfig({
	test: {
		include: ["test/**/*.test.ts"],
		environment: "node",
	},
});
