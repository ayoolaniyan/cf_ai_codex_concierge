import { AIChatAgent } from "@cloudflare/ai-chat";

/** Phase 0 stub: replaced in Phase 2. */
export class CodexAgent extends AIChatAgent<Env> {
	override async onChatMessage(): Promise<Response> {
		return new Response("Codex Concierge is not wired up yet.", {
			headers: { "Content-Type": "text/plain" },
		});
	}
}
