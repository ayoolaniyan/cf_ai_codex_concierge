import { routeAgentRequest } from "agents";

export { CodexAgent } from "./agent/codex-agent";
export { AuditWorkflow } from "./workflows/audit";

export default {
	async fetch(request, env) {
		return (await routeAgentRequest(request, env)) ?? new Response("Not found", { status: 404 });
	},
} satisfies ExportedHandler<Env>;
