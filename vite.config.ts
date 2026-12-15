import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import agents from "agents/vite";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [
		agents(),
		react(),
		// Workers AI only runs remotely, so `vite dev` needs `wrangler login`.
		// LOCAL_ONLY=1 skips the remote proxy (UI, routing, state and SQLite work; LLM calls fail).
		cloudflare({ remoteBindings: process.env.LOCAL_ONLY !== "1" }),
	],
	build: {
		// Durable Object / Workflow class names must survive bundling: the Agents SDK
		// resolves agents by class name for workflow callbacks and routing.
		rolldownOptions: { output: { keepNames: true } },
	},
});
