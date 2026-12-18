import { describe, expect, it } from "vitest";
import { looksLikeSecret, noSecretsInTree } from "../../src/codex/rules/no-secrets-in-tree";
import { snap } from "../fixtures";

describe("no-secrets-in-tree", () => {
	it.each([".env", "api/.env.production", "certs/server.pem", "tls.key", "deploy/id_rsa", "id_ed25519", ".dev.vars", "keystore.jks", "credentials.json"])(
		"flags %s",
		(p) => {
			expect(looksLikeSecret(p)).toBe(true);
		},
	);
	it.each([".env.example", ".env.sample", ".dev.vars.example", "id_rsa.pub", "src/env.ts", "docs/keys.md", "environment.yml"])(
		"allows %s",
		(p) => {
			expect(looksLikeSecret(p)).toBe(false);
		},
	);
	it("passes for a clean tree", () => {
		expect(noSecretsInTree.evaluate(snap({}, ["README.md", ".env.example"])).passed).toBe(true);
	});
	it("fails as critical with evidence", () => {
		const f = noSecretsInTree.evaluate(snap({}, ["README.md", ".env", "certs/key.pem"]));
		expect(f).toMatchObject({ passed: false, severity: "critical", evidence: [".env", "certs/key.pem"] });
	});
});
