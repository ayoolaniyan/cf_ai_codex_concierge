import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import agents from "agents/vite";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [agents(), react(), cloudflare()],
	build: {
		// Durable Object / Workflow class names must survive bundling: the Agents SDK
		// resolves agents by class name for workflow callbacks and routing.
		rolldownOptions: { output: { keepNames: true } },
	},
});
