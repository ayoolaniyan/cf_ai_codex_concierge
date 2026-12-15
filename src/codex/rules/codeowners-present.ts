import { findFirst } from "../paths";
import type { Rule } from "../types";
import { fail, noFiles, pass } from "./helpers";

const LOCATIONS = ["CODEOWNERS", ".github/CODEOWNERS", "docs/CODEOWNERS"] as const;

export const codeownersPresent: Rule = {
	id: "codeowners-present",
	severity: "medium",
	description: "A CODEOWNERS file exists in the root, .github/ or docs/.",
	rationale: "CODEOWNERS routes reviews to accountable owners automatically and enables required-owner approval.",
	requiredFiles: noFiles,
	evaluate(s) {
		const found = findFirst(s.paths, LOCATIONS);
		return found
			? pass(codeownersPresent, `${found} found.`, [found])
			: fail(codeownersPresent, `No CODEOWNERS file in any of: ${LOCATIONS.join(", ")}.`);
	},
};
