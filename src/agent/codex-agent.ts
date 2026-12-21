import { AIChatAgent, type OnChatMessageOptions } from "@cloudflare/ai-chat";
import type { Connection } from "agents";
import { createAI } from "agents/models/ai-sdk";
import { convertToModelMessages, InvalidToolInputError, isStepCount, NoSuchToolError, pruneMessages, streamText } from "ai";
import { codexRules, validateCustomRule } from "../codex/custom-rules";
import { BUILT_IN_RULE_IDS } from "../codex/rules/index";
import type { CustomRule, Rule } from "../codex/types";
import { parseRepoRef, type RepoRef, repoKey } from "../github/repo-ref";
import { applyProgress, failSteps, initialSteps, isAuditProgress } from "../shared/audit-steps";
import {
	type AuditReport,
	type CodexExceptionRecord,
	type CodexState,
	INITIAL_STATE,
	type LastAudit,
	type ScheduleSummary,
} from "../shared/types";
import type { AuditCompletion } from "../workflows/audit";
import { decodeAuditError } from "../workflows/errors";
import type { AuditParams } from "../workflows/pipeline";
import { CodexDb } from "./db";
import { detectAuditIntent, lastUserText, stepPolicy } from "./intent";
import { AUDIT_WINDOW_MS, auditRateLimitError, isScheduleExpired, SCHEDULE_TTL_MS, scheduleLimitError } from "./limits";
import { systemPrompt } from "./prompts";
import { diffMarkdown, reportMarkdown } from "./report-view";
import { type AuditOutcome, createTools, type ScheduleRequest, type ToolHost } from "./tools";

/** Recent UI messages sent to the model; older history stays in SQLite but is not replayed. */
const HISTORY_WINDOW = 24;
const DAY_MS = 86_400_000;
const WORKFLOW = "AUDIT_WORKFLOW";
/** How long startAudit waits for the workflow before handing back "still running". */
const AUDIT_WAIT_MS = 120_000;
/** A "running" audit older than this is considered stuck and does not block new audits. */
const STALE_RUNNING_MS = 10 * 60_000;
/** Daily re-audit time (UTC). */
const DAILY_CRON = "0 8 * * *";
const DEMO_DELAY_SECONDS = 60;

interface ScheduledAuditPayload {
	repo: string;
	/** ISO time after which a daily re-audit stops (absent on one-shots and on pre-limit schedules). */
	expiresAt?: string;
}
interface ScheduleExpiryPayload {
	scheduleId: string;
	repo: string;
}
interface ExceptionExpiryPayload {
	exceptionId: string;
}

export class CodexAgent extends AIChatAgent<Env, CodexState> implements ToolHost {
	override initialState: CodexState = INITIAL_STATE;
	override maxPersistedMessages = 200;

	/** Our tables live next to the SDK's own tables in the agent's SQLite database. */
	private readonly db = (() => {
		const db = new CodexDb(this.sql.bind(this));
		db.migrate();
		return db;
	})();

	/** In-memory waiters for audits started from a chat turn (instanceId → resolver). */
	private readonly waiters = new Map<string, (outcome: AuditOutcome) => void>();

	/** Refresh derived panel data on every wake (drops exceptions that expired while asleep). */
	override async onStart(): Promise<void> {
		await this.refreshPanel();
	}

	/** State is server-authoritative: clients can read it but never write it. */
	override validateStateChange(_next: CodexState, source: Connection | "server"): void {
		if (source !== "server") throw new Error("Codex state is read-only for clients.");
	}

	override async onChatMessage(
		onFinish: Parameters<AIChatAgent<Env, CodexState>["onChatMessage"]>[0],
		options?: OnChatMessageOptions,
	): Promise<Response> {
		const ai = createAI({ binding: this.env.AI });
		const rules = this.rules();
		// Force startAudit only on a fresh user turn that clearly asks for an audit.
		const isFreshTurn = this.messages.at(-1)?.role === "user";
		const forceAudit = isFreshTurn && detectAuditIntent(lastUserText(this.messages)) !== null;

		const modelMessages = pruneMessages({
			messages: await convertToModelMessages(this.messages.slice(-HISTORY_WINDOW)),
			toolCalls: "before-last-6-messages",
			emptyMessages: "remove",
		});

		const instructions = systemPrompt({ rules, activeRepo: this.state.activeRepo, today: new Date().toISOString().slice(0, 10) });
		const result = streamText({
			model: ai(this.env.MODEL_ID),
			instructions,
			messages: modelMessages,
			tools: createTools(this),
			stopWhen: isStepCount(3),
			maxOutputTokens: 1500,
			temperature: 0.2,
			prepareStep: ({ stepNumber, steps }) => stepPolicy(stepNumber, steps.at(-1)?.toolCalls.length ?? 0, forceAudit, instructions),
			abortSignal: options?.abortSignal,
			onFinish,
		});

		return result.toUIMessageStreamResponse({
			onError: (err) => {
				// Tool-call mistakes are the model's, and are safe and useful to show; anything else stays generic.
				if (InvalidToolInputError.isInstance(err) || NoSuchToolError.isInstance(err)) return `Invalid tool call: ${err.message.slice(0, 300)}`;
				console.error("chat stream error", err);
				return "The model call failed. Please try again in a moment.";
			},
		});
	}

	// ── ToolHost ────────────────────────────────────────────────────────────

	get activeRepo(): string | null {
		return this.state.activeRepo;
	}

	rules(): Rule[] {
		return codexRules(this.state.customRules);
	}

	/** Starts the durable AuditWorkflow and waits (bounded) for its result. */
	async audit(ref: RepoRef): Promise<AuditOutcome> {
		const started = await this.startAuditRun(ref);
		if (!started.ok) return started;
		return this.waitForAudit(started.instanceId, started.repo);
	}

	recentAudits(repo: string, limit: number): AuditReport[] {
		return this.db.audits(repo, limit);
	}

	latestReport(repo: string): AuditReport | undefined {
		return this.db.latestAudit(repo);
	}

	addCustomRule(rule: CustomRule): { ok: true; rule: CustomRule } | { ok: false; error: string } {
		const result = validateCustomRule(rule, this.state.customRules);
		if (result.ok) {
			this.setState({ ...this.state, customRules: [...this.state.customRules, result.rule] });
			this.setState({ ...this.state, codex: this.codexSummary() });
		}
		return result;
	}

	async addException(input: { repo: string; ruleId: string; reason: string; days: number }): Promise<CodexExceptionRecord> {
		const now = Date.now();
		const record: CodexExceptionRecord = {
			id: crypto.randomUUID(),
			repo: input.repo,
			ruleId: input.ruleId,
			reason: input.reason,
			createdAt: new Date(now).toISOString(),
			expiresAt: new Date(now + input.days * DAY_MS).toISOString(),
		};
		this.db.addException(record);
		// Exception expiry: a one-shot reminder at expiresAt; audits already ignore it from then on.
		await this.schedule<ExceptionExpiryPayload>(new Date(record.expiresAt), "onExceptionExpired", { exceptionId: record.id });
		await this.refreshPanel();
		return record;
	}

	async scheduleReaudit(
		repo: string,
		cadence: ScheduleRequest,
	): Promise<{ ok: true; schedules: ScheduleSummary[]; cancelled: number } | { ok: false; error: string }> {
		if (!parseRepoRef(repo)) return { ok: false, error: `"${repo}" is not a valid repository.` };
		const active = await this.auditSchedules();
		// Replace (not stack) recurring schedules; "off" also cancels pending one-shots.
		const toCancel = active.filter((s) => s.payload.repo === repo && (cadence === "off" || (cadence === "daily" && s.type === "cron")));
		if (cadence !== "off") {
			const limited = scheduleLimitError(active.length, toCancel.length);
			if (limited) return { ok: false, error: limited };
		}
		let cancelled = 0;
		for (const s of toCancel) cancelled += (await this.cancelAuditSchedule(s.id)) ? 1 : 0;
		if (cadence === "daily") {
			// Daily re-audits auto-expire: a one-shot at expiresAt cancels the cron schedule.
			const expiresAt = new Date(Date.now() + SCHEDULE_TTL_MS).toISOString();
			const daily = await this.schedule<ScheduledAuditPayload>(DAILY_CRON, "runScheduledAudit", { repo, expiresAt });
			await this.schedule<ScheduleExpiryPayload>(new Date(expiresAt), "onScheduleExpired", { scheduleId: daily.id, repo });
		}
		if (cadence === "once") await this.schedule<ScheduledAuditPayload>(DEMO_DELAY_SECONDS, "runScheduledAudit", { repo });
		await this.refreshPanel();
		return { ok: true, cancelled, schedules: this.state.schedules.filter((s) => s.repo === repo) };
	}

	// ── Scheduler callbacks (invoked by name) ───────────────────────────────

	/** Scheduled re-audit: no chat turn is waiting, so the result is posted to chat on completion. */
	async runScheduledAudit(payload: ScheduledAuditPayload): Promise<void> {
		const ref = parseRepoRef(payload.repo);
		if (!ref) return;
		// Backstop for the expiry one-shot: an expired daily schedule never runs again.
		if (isScheduleExpired(payload.expiresAt, Date.now())) {
			const expired = (await this.auditSchedules()).filter((s) => s.payload.repo === payload.repo && s.payload.expiresAt === payload.expiresAt);
			return this.expireSchedules(payload.repo, expired.map((s) => s.id));
		}
		const started = await this.startAuditRun(ref);
		if (!started.ok) await this.postAssistantMessage(`**Scheduled audit of \`${payload.repo}\` skipped:** ${started.error}`);
		await this.refreshPanel();
	}

	async onScheduleExpired(payload: ScheduleExpiryPayload): Promise<void> {
		await this.expireSchedules(payload.repo, [payload.scheduleId]);
	}

	async onExceptionExpired(payload: ExceptionExpiryPayload): Promise<void> {
		const e = this.db.getException(payload.exceptionId);
		await this.refreshPanel();
		if (!e) return;
		await this.postAssistantMessage(
			`**Exception expired:** \`${e.ruleId}\` on \`${e.repo}\` (reason: "${e.reason}") expired at ${e.expiresAt.slice(0, 10)}. The rule is enforced again from the next audit.`,
		);
	}

	// ── Workflow RPC + callbacks ────────────────────────────────────────────

	/** Called by AuditWorkflow's persist step over RPC. Idempotent. */
	async saveAuditReport(report: AuditReport): Promise<void> {
		this.db.saveAudit(report);
	}

	override async onWorkflowProgress(workflowName: string, instanceId: string, progress: unknown): Promise<void> {
		const last = this.state.lastAudit;
		if (workflowName !== WORKFLOW || last.instanceId !== instanceId || !isAuditProgress(progress)) return;
		this.setLastAudit({ ...last, steps: applyProgress(last.steps, progress) });
	}

	override async onWorkflowComplete(workflowName: string, instanceId: string, result?: unknown): Promise<void> {
		if (workflowName !== WORKFLOW) return;
		const auditId = (result as Partial<AuditCompletion> | undefined)?.auditId;
		const report = auditId ? this.db.getAudit(auditId) : undefined;
		if (!report) return this.onWorkflowError(workflowName, instanceId, "The audit finished but its report could not be found.");

		const last = this.state.lastAudit;
		this.setState({
			...this.state,
			activeRepo: report.repo,
			lastAudit:
				last.instanceId === instanceId
					? { ...last, status: "complete", score: report.score, auditId: report.id, finishedAt: new Date().toISOString() }
					: last,
		});
		await this.refreshPanel();
		await this.settle(instanceId, { ok: true, report }, () => {
			const previous = this.db.audits(report.repo, 1, 1)[0];
			const body = reportMarkdown(report, this.rules());
			return previous ? `${body}\n\n${diffMarkdown(previous, report)}` : body;
		});
	}

	override async onWorkflowError(workflowName: string, instanceId: string, error: string): Promise<void> {
		if (workflowName !== WORKFLOW) return;
		const { error: message, hint } = decodeAuditError(error);
		const last = this.state.lastAudit;
		if (last.instanceId === instanceId) {
			this.setLastAudit({
				...last,
				status: "error",
				message: hint ? `${message} ${hint}` : message,
				finishedAt: new Date().toISOString(),
				steps: last.steps.some((s) => s.status === "error") ? last.steps : failSteps(last.steps, message),
			});
		}
		await this.settle(instanceId, { ok: false, error: message, ...(hint ? { hint } : {}) }, () =>
			`**Audit of \`${last.repo ?? "repository"}\` failed:** ${message}${hint ? `\n\n${hint}` : ""}`,
		);
	}

	// ── internals ───────────────────────────────────────────────────────────

	/** Starts an AuditWorkflow run (shared by chat audits and scheduled audits). */
	private async startAuditRun(ref: RepoRef): Promise<{ ok: true; instanceId: string; repo: string } | { ok: false; error: string }> {
		const repo = repoKey(ref);
		const current = this.state.lastAudit;
		if (current.status === "running" && current.startedAt && Date.now() - Date.parse(current.startedAt) < STALE_RUNNING_MS) {
			return { ok: false, error: `An audit of ${current.repo} is already running. Wait for it to finish.` };
		}

		const now = new Date();
		const limited = auditRateLimitError(this.db.auditStartsSince(now.getTime() - AUDIT_WINDOW_MS), now.getTime());
		if (limited) return { ok: false, error: limited };

		const params: AuditParams = {
			owner: ref.owner,
			repo: ref.repo,
			auditId: crypto.randomUUID(),
			requestedAt: now.toISOString(),
			customRules: this.state.customRules,
			exceptions: this.db.activeExceptions(repo, now).map(({ ruleId, reason, expiresAt }) => ({ ruleId, reason, expiresAt })),
		};

		try {
			const instanceId = await this.runWorkflow(WORKFLOW, params, { metadata: { repo, auditId: params.auditId } });
			this.db.recordAuditStart(now.getTime(), now.getTime() - AUDIT_WINDOW_MS);
			this.setLastAudit({ status: "running", repo, auditId: params.auditId, instanceId, startedAt: now.toISOString(), steps: initialSteps() });
			return { ok: true, instanceId, repo };
		} catch (err) {
			const error = `Could not start the audit workflow: ${err instanceof Error ? err.message : String(err)}`;
			this.setLastAudit({ status: "error", repo, message: error, startedAt: now.toISOString(), finishedAt: new Date().toISOString(), steps: [] });
			return { ok: false, error };
		}
	}

	/** The scheduled re-audits (not exception or expiry reminders) this session holds. */
	private async auditSchedules() {
		const result = [];
		for (const s of await this.listSchedules()) {
			const payload = s.payload as Partial<ScheduledAuditPayload> | undefined;
			if (s.callback === "runScheduledAudit" && typeof payload?.repo === "string") result.push({ ...s, payload: payload as ScheduledAuditPayload });
		}
		return result;
	}

	/** Cancels a re-audit schedule together with its pending expiry one-shot. */
	private async cancelAuditSchedule(id: string): Promise<boolean> {
		for (const s of await this.listSchedules()) {
			if (s.callback === "onScheduleExpired" && (s.payload as Partial<ScheduleExpiryPayload> | undefined)?.scheduleId === id) await this.cancelSchedule(s.id);
		}
		return this.cancelSchedule(id);
	}

	/** Cancels expired daily schedules and says so in chat (once: a second call finds nothing to cancel). */
	private async expireSchedules(repo: string, ids: string[]): Promise<void> {
		let cancelled = 0;
		for (const id of ids) cancelled += (await this.cancelAuditSchedule(id)) ? 1 : 0;
		await this.refreshPanel();
		if (cancelled === 0) return;
		const days = SCHEDULE_TTL_MS / 86_400_000;
		await this.postAssistantMessage(`**Daily re-audit of \`${repo}\` expired** after ${days} days. Ask me to schedule it again if you still need it.`);
	}

	private codexSummary(): CodexState["codex"] {
		return this.rules().map((r) => ({ id: r.id, severity: r.severity, description: r.description, builtIn: BUILT_IN_RULE_IDS.has(r.id) }));
	}

	/** Recomputes side-panel data (codex, active exceptions, history, schedules) into synced state. */
	private async refreshPanel(): Promise<void> {
		const repo = this.state.activeRepo;
		const schedules: ScheduleSummary[] = (await this.auditSchedules()).map((s) => ({
			id: s.id,
			repo: s.payload.repo,
			cadence: s.type === "cron" || s.type === "interval" ? "daily" : "once",
			nextRunAt: new Date(s.time * 1000).toISOString(),
			...(s.type === "cron" ? { cron: s.cron } : {}),
			...(s.payload.expiresAt ? { expiresAt: s.payload.expiresAt } : {}),
		}));
		this.setState({
			...INITIAL_STATE, // fills fields missing from state persisted by older versions
			...this.state,
			codex: this.codexSummary(),
			exceptions: repo ? this.db.activeExceptions(repo, new Date()) : [],
			history: repo ? this.db.history(repo, 10) : [],
			schedules: schedules.sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt)),
		});
	}

	private waitForAudit(instanceId: string, repo: string): Promise<AuditOutcome> {
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				this.waiters.delete(instanceId);
				resolve({ ok: "running", repo });
			}, AUDIT_WAIT_MS);
			this.waiters.set(instanceId, (outcome) => {
				clearTimeout(timer);
				resolve(outcome);
			});
		});
	}

	/** Hands the outcome to a waiting tool call, or posts it to chat if nobody is waiting. */
	private async settle(instanceId: string, outcome: AuditOutcome, markdown: () => string): Promise<void> {
		const waiter = this.waiters.get(instanceId);
		if (waiter) {
			this.waiters.delete(instanceId);
			waiter(outcome);
			return;
		}
		await this.postAssistantMessage(markdown());
	}

	/** Appends a deterministic assistant message (no LLM turn) and broadcasts it. */
	private async postAssistantMessage(text: string): Promise<void> {
		await this.persistMessages([...this.messages, { id: crypto.randomUUID(), role: "assistant", parts: [{ type: "text", text }] }]);
	}

	private setLastAudit(lastAudit: LastAudit): void {
		this.setState({ ...this.state, lastAudit });
	}
}
