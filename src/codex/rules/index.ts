import type { Rule } from "../types";
import { ciPresent } from "./ci-present";
import { codeownersPresent } from "./codeowners-present";
import { dependabotOrRenovate } from "./dependabot-or-renovate";
import { dockerfileNonroot } from "./dockerfile-nonroot";
import { licensePresent } from "./license-present";
import { lockfilePresent } from "./lockfile-present";
import { noSecretsInTree } from "./no-secrets-in-tree";
import { pinnedActions } from "./pinned-actions";
import { readmePresent } from "./readme-present";
import { securityPolicy } from "./security-policy";

/** The built-in engineering codex. Lives in code, so changing it means a reviewed PR. */
export const BUILT_IN_RULES: readonly Rule[] = [
	readmePresent,
	licensePresent,
	codeownersPresent,
	ciPresent,
	pinnedActions,
	dependabotOrRenovate,
	lockfilePresent,
	securityPolicy,
	dockerfileNonroot,
	noSecretsInTree,
];

export const BUILT_IN_RULE_IDS: ReadonlySet<string> = new Set(BUILT_IN_RULES.map((r) => r.id));
