import { basename } from "../paths";
import type { Rule } from "../types";
import { fail, noFiles, pass } from "./helpers";

const MAX_EVIDENCE = 20;

/** Safe templates that look like secret files by name. */
const ALLOWED = /^\.(env|dev\.vars)\.(example|sample|template|dist|defaults)$/i;

const SECRET_NAMES: readonly RegExp[] = [
	/^\.env$/i,
	/^\.env\..+$/i, // .env.local, .env.production, …
	/^\.dev\.vars(\..+)?$/i, // Cloudflare Workers local secrets
	/\.(pem|key|p12|pfx|jks|keystore|ppk|kdbx)$/i,
	/^id_(rsa|dsa|ecdsa|ed25519)$/i, // private SSH keys (the .pub halves are fine)
	/^\.htpasswd$/i,
	/^\.netrc$/i,
	/^credentials(\.json)?$/i,
	/^service[-_]?account.*\.json$/i,
];

export function looksLikeSecret(path: string): boolean {
	const name = basename(path);
	if (ALLOWED.test(name)) return false;
	return SECRET_NAMES.some((re) => re.test(name));
}

export const noSecretsInTree: Rule = {
	id: "no-secrets-in-tree",
	severity: "critical",
	description: "No committed files that typically hold secrets (.env, *.pem, *.key, id_rsa, …).",
	rationale: "Anything committed stays in git history forever; a leaked key must be treated as compromised and rotated.",
	requiredFiles: noFiles,
	evaluate(s) {
		const hits = s.paths.filter(looksLikeSecret);
		return hits.length > 0
			? fail(noSecretsInTree, `${hits.length} file(s) that commonly contain secrets are committed.`, hits.slice(0, MAX_EVIDENCE))
			: pass(noSecretsInTree, "No secret-looking files found in the tree.");
	},
};
