import { AgentWorkflow, type AgentWorkflowEvent, type AgentWorkflowStep } from "agents/workflows";
import type { CodexAgent } from "../agent/codex-agent";

export interface AuditParams {
	owner: string;
	repo: string;
}

/** Phase 0 stub: real steps land in Phase 3. */
export class AuditWorkflow extends AgentWorkflow<CodexAgent, AuditParams> {
	override async run(event: AgentWorkflowEvent<AuditParams>, step: AgentWorkflowStep) {
		await step.reportComplete({ owner: event.payload.owner, repo: event.payload.repo });
	}
}
