import { AIChatAgent, type OnChatMessageOptions } from "@cloudflare/ai-chat";
import type { Connection } from "agents";
import { createAI } from "agents/models/ai-sdk";
import { convertToModelMessages, InvalidToolInputError, isStepCount, NoSuchToolError, pruneMessages, streamText } from "ai";
import { codexRules, validateCustomRule } from "../codex/custom-rules";
import type { CustomRule, Rule } from "../codex/types";
import { type RepoRef, repoKey } from "../github/repo-ref";
import { applyProgress, failSteps, initialSteps, isAuditProgress } from "../shared/audit-steps";
import { type AuditReport, type CodexExceptionRecord, type CodexState, INITIAL_STATE, type LastAudit } from "../shared/types";
import type { AuditCompletion } from "../workflows/audit";
import { decodeAuditError } from "../workflows/errors";
import type { AuditParams } from "../workflows/pipeline";
import { CodexDb } from "./db";
import { detectAuditIntent, lastUserText, stepPolicy } from "./intent";
import { systemPrompt } from "./prompts";
import { reportMarkdown } from "./report-view";
import { type AuditOutcome, createTools, type ToolHost } from "./tools";

/** Recent UI messages sent to the model; older history stays in SQLite but is not replayed. */
const HISTORY_WINDOW = 24;
const DAY_MS = 86_400_000;
const WORKFLOW = "AUDIT_WORKFLOW";
/** How long startAudit waits for the workflow before handing back "still running". */
const AUDIT_WAIT_MS = 120_000;
/** A "running" audit older than this is considered stuck and does not block new audits. */
const STALE_RUNNING_MS = 10 * 60_000;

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
		const repo = repoKey(ref);
		const current = this.state.lastAudit;
		if (current.status === "running" && current.startedAt && Date.now() - Date.parse(current.startedAt) < STALE_RUNNING_MS) {
			return { ok: false, error: `An audit of ${current.repo} is already running. Wait for it to finish.` };
		}

		const now = new Date();
		const params: AuditParams = {
			owner: ref.owner,
			repo: ref.repo,
			auditId: crypto.randomUUID(),
			requestedAt: now.toISOString(),
			customRules: this.state.customRules,
			exceptions: this.db.activeExceptions(repo, now).map(({ ruleId, reason, expiresAt }) => ({ ruleId, reason, expiresAt })),
		};

		let instanceId: string;
		try {
			instanceId = await this.runWorkflow(WORKFLOW, params, { metadata: { repo, auditId: params.auditId } });
		} catch (err) {
			const error = `Could not start the audit workflow: ${err instanceof Error ? err.message : String(err)}`;
			this.setLastAudit({ status: "error", repo, message: error, startedAt: now.toISOString(), finishedAt: new Date().toISOString(), steps: [] });
			return { ok: false, error };
		}

		this.setLastAudit({ status: "running", repo, auditId: params.auditId, instanceId, startedAt: now.toISOString(), steps: initialSteps() });
		return this.waitForAudit(instanceId, repo);
	}

	latestReport(repo: string): AuditReport | undefined {
		return this.db.latestAudit(repo);
	}

	addCustomRule(rule: CustomRule): { ok: true; rule: CustomRule } | { ok: false; error: string } {
		const result = validateCustomRule(rule, this.state.customRules);
		if (result.ok) this.setState({ ...this.state, customRules: [...this.state.customRules, result.rule] });
		return result;
	}

	addException(input: { repo: string; ruleId: string; reason: string; days: number }): CodexExceptionRecord {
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
		return record;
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
		await this.settle(instanceId, { ok: true, report }, () => reportMarkdown(report, this.rules()));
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
