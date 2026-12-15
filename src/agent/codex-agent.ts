import { AIChatAgent, type OnChatMessageOptions } from "@cloudflare/ai-chat";
import type { Connection } from "agents";
import { createAI } from "agents/models/ai-sdk";
import { convertToModelMessages, isStepCount, pruneMessages, streamText } from "ai";
import { codexRules, validateCustomRule } from "../codex/custom-rules";
import type { CustomRule, Rule } from "../codex/types";
import { type RepoRef, repoKey } from "../github/repo-ref";
import { type AuditReport, type CodexExceptionRecord, type CodexState, INITIAL_STATE, type LastAudit } from "../shared/types";
import { describeAuditError, runAudit } from "./audit";
import { CodexDb } from "./db";
import { detectAuditIntent, lastUserText } from "./intent";
import { systemPrompt } from "./prompts";
import { type AuditOutcome, createTools, type ToolHost } from "./tools";

/** Recent UI messages sent to the model; older history stays in SQLite but is not replayed. */
const HISTORY_WINDOW = 24;
const DAY_MS = 86_400_000;

export class CodexAgent extends AIChatAgent<Env, CodexState> implements ToolHost {
	override initialState: CodexState = INITIAL_STATE;
	override maxPersistedMessages = 200;

	/** Our tables live next to the SDK's own tables in the agent's SQLite database. */
	private readonly db = (() => {
		const db = new CodexDb(this.sql.bind(this));
		db.migrate();
		return db;
	})();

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

		const result = streamText({
			model: ai(this.env.MODEL_ID),
			system: systemPrompt({ rules, activeRepo: this.state.activeRepo, today: new Date().toISOString().slice(0, 10) }),
			messages: modelMessages,
			tools: createTools(this),
			stopWhen: isStepCount(5),
			maxOutputTokens: 1500,
			temperature: 0.2,
			prepareStep: ({ stepNumber }) =>
				forceAudit && stepNumber === 0 ? { toolChoice: { type: "tool" as const, toolName: "startAudit" as const } } : undefined,
			abortSignal: options?.abortSignal,
			onFinish,
		});

		return result.toUIMessageStreamResponse({
			onError: (err) => {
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

	async audit(ref: RepoRef): Promise<AuditOutcome> {
		const repo = repoKey(ref);
		const startedAt = new Date().toISOString();
		this.setLastAudit({ status: "running", repo, startedAt, steps: [] });
		try {
			const now = new Date();
			const report = await runAudit({
				ref,
				customRules: this.state.customRules,
				exceptions: this.db.activeExceptions(repo, now),
				githubToken: this.env.GITHUB_TOKEN,
				now,
			});
			this.db.saveAudit(report);
			this.setState({
				...this.state,
				activeRepo: report.repo,
				lastAudit: { status: "complete", repo: report.repo, auditId: report.id, score: report.score, startedAt, finishedAt: new Date().toISOString(), steps: [] },
			});
			return { ok: true, report };
		} catch (err) {
			const { error, hint } = describeAuditError(err);
			this.setLastAudit({ status: "error", repo, startedAt, finishedAt: new Date().toISOString(), message: hint ? `${error} ${hint}` : error, steps: [] });
			return { ok: false, error, ...(hint ? { hint } : {}) };
		}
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

	private setLastAudit(lastAudit: LastAudit): void {
		this.setState({ ...this.state, lastAudit });
	}
}
