import type { Finding, Rule } from "../types";

type RuleMeta = Pick<Rule, "id" | "severity">;

export function pass(rule: RuleMeta, message: string, evidence?: string[]): Finding {
	return { ruleId: rule.id, severity: rule.severity, passed: true, message, ...(evidence ? { evidence } : {}) };
}

export function fail(rule: RuleMeta, message: string, evidence?: string[]): Finding {
	return { ruleId: rule.id, severity: rule.severity, passed: false, message, ...(evidence ? { evidence } : {}) };
}

/** Rule that only needs the path list, never file contents. */
export const noFiles = (): string[] => [];
