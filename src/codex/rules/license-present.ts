import type { Rule } from "../types";
import { fail, noFiles, pass } from "./helpers";

const LICENSE = /^(licen[cs]e|copying)(\.(md|txt|rst))?$|^licen[cs]e-[a-z0-9.-]+$/i;

export const licensePresent: Rule = {
	id: "license-present",
	severity: "medium",
	description: "A LICENSE (or COPYING) file exists in the repo root.",
	rationale: "Without a license, nobody can legally reuse the code, and legal review blocks adoption.",
	requiredFiles: noFiles,
	evaluate(s) {
		const license = s.paths.find((p) => LICENSE.test(p));
		return license ? pass(licensePresent, `${license} found.`, [license]) : fail(licensePresent, "No LICENSE file found in the repository root.");
	},
};
