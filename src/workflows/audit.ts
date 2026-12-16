import { createAI } from "agents/models/ai-sdk";
import { AgentWorkflow, type AgentWorkflowEvent, type AgentWorkflowStep } from "agents/workflows";
import type { CodexAgent } from "../agent/codex-agent";
import { GitHubClient } from "../github/client";
import type { AuditProgress } from "../shared/audit-steps";
import { encodeAuditError } from "./errors";
import { type AuditParams, runAuditPipeline, type StepRunner } from "./pipeline";
import { generateTriage } from "./triage";

export type { AuditParams } from "./pipeline";

/** Result passed to CodexAgent#onWorkflowComplete. */
export interface AuditCompletion {
	auditId: string;
	repo: string;
	score: number;
}

/**
 * Durable audit: fetch-repo-meta → fetch-tree → fetch-files → evaluate-rules → llm-triage → persist.
 * Runs on the Workflows engine (not inside the agent); progress and results flow back over RPC.
 */
export class AuditWorkflow extends AgentWorkflow<CodexAgent, AuditParams, AuditProgress> {
	override async run(event: AgentWorkflowEvent<AuditParams>, step: AgentWorkflowStep) {
		const params = event.payload;
		const ai = createAI({ binding: this.env.AI });

		const runner: StepRunner = {
			// WorkflowStep#do constrains T to Rpc.Serializable; every step here returns plain JSON data.
			do: (name, config, fn) => step.do(name, config, fn as Parameters<typeof step.do>[2]) as ReturnType<typeof fn>,
		};

		const outcome = await runAuditPipeline(params, {
			step: runner,
			progress: (p) => this.reportProgress(p),
			github: new GitHubClient({ token: this.env.GITHUB_TOKEN }),
			triage: (input) => generateTriage(ai(this.env.MODEL_ID), input),
			persist: async (report) => {
				await this.agent.saveAuditReport(report);
			},
		});

		if (outcome.ok) {
			const completion: AuditCompletion = { auditId: outcome.report.id, repo: outcome.report.repo, score: outcome.report.score };
			await step.reportComplete(completion);
		} else {
			await step.reportError(encodeAuditError(outcome));
		}
	}
}
