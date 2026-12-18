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
				test: { name: "workers", include: ["test/integration/**/*.test.ts"] },
			},
		],
	},
});
