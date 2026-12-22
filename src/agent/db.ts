import type { AuditSummary, Finding } from "../codex/types";
import type { AuditHistoryItem, AuditReport, CodexExceptionRecord, Triage, TriageStatus } from "../shared/types";

type SqlValue = string | number | boolean | null;
/** Matches Agent#sql: a tagged template whose interpolations are bound parameters. */
export type Sql = <T = Record<string, SqlValue>>(strings: TemplateStringsArray, ...values: SqlValue[]) => T[];

interface AuditRow {
	id: string;
	repo: string;
	commit_sha: string | null;
	default_branch: string;
	created_at: string;
	score: number;
	summary_json: string;
	truncated: number;
	triage_status: TriageStatus;
	triage_json: string | null;
}

interface FindingRow {
	rule_id: string;
	severity: Finding["severity"];
	passed: number;
	message: string;
	evidence_json: string | null;
	waived_json: string | null;
}

interface ExceptionRow {
	id: string;
	repo: string;
	rule_id: string;
	reason: string;
	created_at: string;
	expires_at: string;
}

function parse<T>(json: string | null): T | undefined {
	return json ? (JSON.parse(json) as T) : undefined;
}

/** Typed access to the agent's SQLite tables. Every query uses bound parameters. */
export class CodexDb {
	// False positive since oxlint 1.98: `sql` is only called as a tagged template (this.sql`...`), which the rule does not count as a use.
	// oxlint-disable-next-line no-unused-private-class-members
	constructor(private readonly sql: Sql) {}

	migrate(): void {
		this.sql`CREATE TABLE IF NOT EXISTS audits (
			id TEXT PRIMARY KEY,
			repo TEXT NOT NULL,
			commit_sha TEXT,
			default_branch TEXT NOT NULL,
			created_at TEXT NOT NULL,
			score INTEGER NOT NULL,
			summary_json TEXT NOT NULL,
			truncated INTEGER NOT NULL DEFAULT 0,
			triage_status TEXT NOT NULL DEFAULT 'skipped',
			triage_json TEXT
		)`;
		this.sql`CREATE INDEX IF NOT EXISTS audits_repo_created ON audits (repo, created_at DESC)`;
		this.sql`CREATE TABLE IF NOT EXISTS findings (
			audit_id TEXT NOT NULL REFERENCES audits(id) ON DELETE CASCADE,
			rule_id TEXT NOT NULL,
			severity TEXT NOT NULL,
			passed INTEGER NOT NULL,
			message TEXT NOT NULL,
			evidence_json TEXT,
			waived_json TEXT,
			PRIMARY KEY (audit_id, rule_id)
		)`;
		this.sql`CREATE TABLE IF NOT EXISTS exceptions (
			id TEXT PRIMARY KEY,
			repo TEXT NOT NULL,
			rule_id TEXT NOT NULL,
			reason TEXT NOT NULL,
			created_at TEXT NOT NULL,
			expires_at TEXT NOT NULL
		)`;
		this.sql`CREATE INDEX IF NOT EXISTS exceptions_repo ON exceptions (repo, expires_at)`;
		// Start times (epoch ms) of recent audits, for the per-session hourly rate limit.
		this.sql`CREATE TABLE IF NOT EXISTS audit_starts (started_at INTEGER NOT NULL)`;
	}

	/** Records an audit start and drops entries older than `keepSince` (epoch ms). */
	recordAuditStart(at: number, keepSince: number): void {
		this.sql`DELETE FROM audit_starts WHERE started_at < ${keepSince}`;
		this.sql`INSERT INTO audit_starts (started_at) VALUES (${at})`;
	}

	/** Audit start times (epoch ms) at or after `since`. */
	auditStartsSince(since: number): number[] {
		return this.sql<{ started_at: number }>`SELECT started_at FROM audit_starts WHERE started_at >= ${since}`.map((r) => r.started_at);
	}

	/** Idempotent: a retried persist step re-sending the same report is a no-op. */
	saveAudit(r: AuditReport): void {
		this.sql`INSERT OR IGNORE INTO audits (id, repo, commit_sha, default_branch, created_at, score, summary_json, truncated, triage_status, triage_json)
			VALUES (${r.id}, ${r.repo}, ${r.commitSha}, ${r.defaultBranch}, ${r.createdAt}, ${r.score}, ${JSON.stringify(r.summary)},
				${r.truncated ? 1 : 0}, ${r.triageStatus}, ${r.triage ? JSON.stringify(r.triage) : null})`;
		for (const f of r.findings) {
			this.sql`INSERT OR IGNORE INTO findings (audit_id, rule_id, severity, passed, message, evidence_json, waived_json)
				VALUES (${r.id}, ${f.ruleId}, ${f.severity}, ${f.passed ? 1 : 0}, ${f.message},
					${f.evidence ? JSON.stringify(f.evidence) : null}, ${f.waived ? JSON.stringify(f.waived) : null})`;
		}
	}

	/** Most recent audits for a repo, newest first (offset 1 = the previous audit). */
	audits(repo: string, limit = 10, offset = 0): AuditReport[] {
		const rows = this.sql<AuditRow>`SELECT * FROM audits WHERE repo = ${repo} ORDER BY created_at DESC LIMIT ${limit} OFFSET ${offset}`;
		return rows.map((row) => this.hydrate(row));
	}

	getAudit(id: string): AuditReport | undefined {
		const row = this.sql<AuditRow>`SELECT * FROM audits WHERE id = ${id}`[0];
		return row ? this.hydrate(row) : undefined;
	}

	latestAudit(repo: string): AuditReport | undefined {
		return this.audits(repo, 1)[0];
	}

	/** Lightweight history rows for the side panel (no findings). */
	history(repo: string, limit = 10): AuditHistoryItem[] {
		const rows = this.sql<AuditRow>`SELECT * FROM audits WHERE repo = ${repo} ORDER BY created_at DESC LIMIT ${limit}`;
		return rows.map((r) => {
			const summary = JSON.parse(r.summary_json) as AuditSummary;
			return {
				id: r.id,
				repo: r.repo,
				createdAt: r.created_at,
				score: r.score,
				failed: summary.failed,
				waived: summary.waived,
				commitSha: r.commit_sha,
				triageStatus: r.triage_status,
			};
		});
	}

	getException(id: string): CodexExceptionRecord | undefined {
		const r = this.sql<ExceptionRow>`SELECT * FROM exceptions WHERE id = ${id}`[0];
		return r ? { id: r.id, repo: r.repo, ruleId: r.rule_id, reason: r.reason, createdAt: r.created_at, expiresAt: r.expires_at } : undefined;
	}

	addException(e: CodexExceptionRecord): void {
		this.sql`INSERT INTO exceptions (id, repo, rule_id, reason, created_at, expires_at)
			VALUES (${e.id}, ${e.repo}, ${e.ruleId}, ${e.reason}, ${e.createdAt}, ${e.expiresAt})`;
	}

	/** Exceptions for a repo that have not expired at `now`. */
	activeExceptions(repo: string, now: Date): CodexExceptionRecord[] {
		const rows = this.sql<ExceptionRow>`SELECT * FROM exceptions WHERE repo = ${repo} AND expires_at > ${now.toISOString()} ORDER BY expires_at DESC`;
		return rows.map((r) => ({ id: r.id, repo: r.repo, ruleId: r.rule_id, reason: r.reason, createdAt: r.created_at, expiresAt: r.expires_at }));
	}

	private hydrate(row: AuditRow): AuditReport {
		const findings = this.sql<FindingRow>`SELECT rule_id, severity, passed, message, evidence_json, waived_json FROM findings WHERE audit_id = ${row.id} ORDER BY rowid`;
		return {
			id: row.id,
			repo: row.repo,
			commitSha: row.commit_sha,
			defaultBranch: row.default_branch,
			createdAt: row.created_at,
			score: row.score,
			summary: JSON.parse(row.summary_json) as AuditSummary,
			truncated: row.truncated === 1,
			triageStatus: row.triage_status,
			triage: parse<Triage>(row.triage_json) ?? null,
			findings: findings.map((f) => {
				const evidence = parse<string[]>(f.evidence_json);
				const waived = parse<Finding["waived"]>(f.waived_json);
				return {
					ruleId: f.rule_id,
					severity: f.severity,
					passed: f.passed === 1,
					message: f.message,
					...(evidence ? { evidence } : {}),
					...(waived ? { waived } : {}),
				};
			}),
		};
	}
}
