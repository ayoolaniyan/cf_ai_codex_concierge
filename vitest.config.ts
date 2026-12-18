import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		projects: [
			{
				// Pure TS: codex engine, GitHub client (mocked fetch), tools, pipeline orchestration.
				test: { name: "unit", include: ["test/**/*.test.ts"], exclude: ["test/integration/**"], environment: "node" },
			},
			{
				// Real Workers runtime: Durable Object agent + Workflow + SQLite, with GitHub/LLM steps mocked.
				plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" }, remoteBindings: false })],
				// Cold runs (CI) pre-bundle deps on the first Durable Object request, which can exceed 5 s.
				test: { name: "workers", include: ["test/integration/**/*.test.ts"], testTimeout: 30_000, hookTimeout: 30_000 },
			},
		],
	},
});
