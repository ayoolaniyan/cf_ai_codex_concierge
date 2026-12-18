import { findFirst } from "../paths";
import type { Rule } from "../types";
import { fail, noFiles, pass } from "./helpers";

const LOCATIONS = ["SECURITY.md", ".github/SECURITY.md", "docs/SECURITY.md"] as const;

export const securityPolicy: Rule = {
	id: "security-policy",
	severity: "medium",
	description: "A SECURITY.md vulnerability disclosure policy exists (root, .github/ or docs/).",
	rationale: "Researchers need a private way to report vulnerabilities; without one, reports arrive as public issues.",
	requiredFiles: noFiles,
	evaluate(s) {
		const found = findFirst(s.paths, LOCATIONS);
		return found ? pass(securityPolicy, `${found} found.`, [found]) : fail(securityPolicy, "No SECURITY.md found.");
	},
};
