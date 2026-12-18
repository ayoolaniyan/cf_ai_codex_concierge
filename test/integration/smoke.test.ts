import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

describe("worker routing", () => {
	it("routes /agents/codex-agent/<name> to the agent", async () => {
		const res = await exports.default.fetch("https://example.com/agents/codex-agent/smoke/get-messages");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual([]);
	});
	it("rejects agent namespaces that have no binding", async () => {
		const res = await exports.default.fetch("https://example.com/agents/unknown-agent/x");
		expect(res.status).toBe(400);
	});
	it("returns 404 for other worker routes", async () => {
		expect((await exports.default.fetch("https://example.com/api/nope")).status).toBe(404);
	});
});
