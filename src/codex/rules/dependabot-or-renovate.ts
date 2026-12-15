import { findFirst } from "../paths";
import type { Rule } from "../types";
import { fail, noFiles, pass } from "./helpers";

const CONFIGS = [
	".github/dependabot.yml",
	".github/dependabot.yaml",
	"renovate.json",
	"renovate.json5",
	".renovaterc",
	".renovaterc.json",
	".renovaterc.json5",
	".github/renovate.json",
	".github/renovate.json5",
	".gitlab/renovate.json",
] as const;

export const dependabotOrRenovate: Rule = {
	id: "dependabot-or-renovate",
	severity: "medium",
	description: "Automated dependency updates are configured (Dependabot or Renovate).",
	rationale: "Without automated update PRs, dependencies go stale and known CVEs stay unpatched.",
	requiredFiles: noFiles,
	evaluate(s) {
		const found = findFirst(s.paths, CONFIGS);
		return found
			? pass(dependabotOrRenovate, `${found} found.`, [found])
			: fail(dependabotOrRenovate, "No Dependabot or Renovate configuration found.");
	},
};
