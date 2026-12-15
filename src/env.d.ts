// Secrets are not in wrangler.jsonc, so `wrangler types` cannot see them.
// GITHUB_TOKEN is optional: `npx wrangler secret put GITHUB_TOKEN` (or .dev.vars locally).
interface Env {
	GITHUB_TOKEN?: string;
}
declare namespace Cloudflare {
	interface Env {
		GITHUB_TOKEN?: string;
	}
}
