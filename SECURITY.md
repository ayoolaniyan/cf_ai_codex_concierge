# Security policy

## Supported versions

Only the latest commit on `main` (and the deployed Worker built from it) receives fixes.

## Reporting a vulnerability

Please **do not open a public issue**. Report privately through GitHub's
[private vulnerability reporting](../../security/advisories/new) for this repository.
Include steps to reproduce, the impact you expect, and any proof of concept.

You can expect an acknowledgement within 3 business days and a status update within 10.

## Scope notes

- The app audits **public** GitHub repositories only and refuses private ones.
- `GITHUB_TOKEN` is optional and set with `wrangler secret put`; it is never committed or sent to the model.
- Agent state is server-authoritative: clients cannot write state (`validateStateChange`).
- Exceptions to codex rules require explicit human approval in the chat UI.
