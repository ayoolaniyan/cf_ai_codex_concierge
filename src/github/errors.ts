export type GitHubErrorKind =
	| "invalid-repo"
	| "not-found"
	| "empty-repo"
	| "rate-limited"
	| "unauthorized"
	| "upstream" // 5xx: transient
	| "request-failed" // other 4xx: final
	| "network";

const TOKEN_HINT = "Set a GITHUB_TOKEN secret (`npx wrangler secret put GITHUB_TOKEN`) to raise the limit to 5,000 requests/hour.";

export class GitHubError extends Error {
	override readonly name = "GitHubError";
	constructor(
		readonly kind: GitHubErrorKind,
		message: string,
		readonly status?: number,
		/** When the rate limit resets (ISO), if GitHub told us. */
		readonly resetAt?: string,
	) {
		super(message);
	}

	/** Transient failures are worth retrying; the rest are final. */
	get retryable(): boolean {
		return this.kind === "upstream" || this.kind === "network";
	}

	/** Actionable, user-facing explanation. */
	get hint(): string | undefined {
		switch (this.kind) {
			case "rate-limited":
				return `GitHub API rate limit reached${this.resetAt ? ` (resets ${this.resetAt})` : ""}. ${TOKEN_HINT}`;
			case "unauthorized":
				return "The configured GITHUB_TOKEN was rejected. Check or rotate it.";
			case "not-found":
				return "Check the owner/repo spelling. Private repositories are not supported.";
			default:
				return undefined;
		}
	}
}
