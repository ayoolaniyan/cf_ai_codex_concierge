import { isWorkflowFile } from "../paths";
import type { Rule } from "../types";
import { fail, noFiles, pass } from "./helpers";

export const ciPresent: Rule = {
	id: "ci-present",
	severity: "high",
	description: "At least one GitHub Actions workflow exists in .github/workflows/*.yml.",
	rationale: "Without CI, nothing checks changes automatically before merge, so regressions and policy drift ship.",
	requiredFiles: noFiles,
	evaluate(s) {
		const workflows = s.paths.filter(isWorkflowFile);
		return workflows.length > 0
			? pass(ciPresent, `${workflows.length} workflow file(s) found.`, workflows.slice(0, 10))
			: fail(ciPresent, "No GitHub Actions workflows found in .github/workflows/.");
	},
};
