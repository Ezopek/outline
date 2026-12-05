# Deterministic Wiki linting (fork contract)

This fork extends Outline's built-in MCP server (`server/mcp/tools/`, `server/routes/mcp/`) with deterministic document and Wiki linting. The engine lives in `server/wikiLint/`. This page states only what code and tests do not already carry; [`server/mcp/README.md`](../server/mcp/README.md) holds the roadmap and tool-level behaviour.

## Baseline

- The upstream baseline (release, commit and tag object) is recorded in `FORK.md`.
- Upstream stable releases enter `ezop` as a merge commit following `FORK.md`; urgent single fixes between releases stay backports with their own tests. Never merge or rebase onto `upstream/main`.
- Tests run against another revision do not validate this baseline.

## Scope

- Linting is ordinary program logic. No LLM, no semantic judgment (meaning, truth, relevance, placement, prose quality, language), no secret scanning, no fuzzy anchor inference.
- One shared rule engine serves read-only `lint_document` / `lint_wiki` and enforced `create_document` / `update_document`, all on the existing `/mcp` endpoint.
- Hard enforcement applies only to those two MCP write tools. UI, direct-API and lower-level writer paths are not blocked; `lint_wiki` detects what they leave behind.

## Write classification

Every MCP write tool is listed here; a test fails when a registered tool that is not read-only is missing from this list. Only the two document-authoring tools are classified against the collection policy.

- Enforced in an `enforced` collection (classified first, then linted on the fully projected document): `create_document`, `update_document`.
- Not classified, upstream behaviour: `move_document`, `delete_document`, `restore_document`, `create_collection`, `update_collection`, `delete_collection`, `create_comment`, `update_comment`, `delete_comment`, `create_attachment`. They do not author a document body; what they leave behind (a document moved out of its parent's collection, for example) is found by `lint_wiki`.

## Policy model

- Policy is per collection, loaded from server-side configuration (see `server/wikiLint/policy.example.json`). Workspace-specific schemas, templates, policy values and document IDs stay in that configuration. Reusable code, issue codes, tool descriptions, examples and fixtures stay environment-independent.
- `activation` is `read_only` or `enforced`. Unconfigured and `read_only` collections keep upstream write behaviour and response shape.
- Policy for a write is selected from the post-operation collection.
- An invalid or malformed collection entry fails closed: writes into that collection are rejected with a distinct System Failure. In an actor-readable lint scope an invalid policy is a System Failure, never clean and never "not evaluated".
- Runtime validation failures (`VALIDATION_RUNTIME_FAILED`, `VALIDATION_TIMEOUT`) fail closed by default. They may fail open only for documents within the write-eligibility limits (`server/wikiLint/application/writeDecision.ts`) and only through explicit per-collection policy; such a write returns an unmistakable `degraded_validation`.

## Issue codes and severity

- The registry in `server/wikiLint/core/registry.ts` is closed. Each rule kind emits exactly one code and each code has one fixed severity; configuration cannot change severity.
- Classes: `error`, `warning`, `system_failure`. Errors block enforced writes. Warnings are returned and never block. System Failures fail closed as described above.
- Identical authorized input, policy, request and Wiki state yield identical ordered results, stable codes, safe locations and completeness.
- A result is never reported clean when work was incomplete (timeout, limit, isolated failure); completed work is kept and the incompleteness is stated.

## Enforced writes

- Validate `create_document` and every `update_document` mode (`replace`, `append`, `prepend`, `patch`) against the fully projected post-edit document (title and body), using Outline's own edit semantics, not the incoming fragment.
- `update_document` accepts an optional `expectedRevision`; a stale one is rejected as `document_conflict` (with `currentRevision`) under the write's lock and does not change write classification.
- A rejected write persists nothing and has no externally visible side effects (media, queues, events).
- Visible metadata is one `* ` bullet list without blank lines, the form Outline's Markdown serializer writes. Equivalent `- ` input lints clean and converges to the canonical form.

## Authorization and disclosure

- Existing authentication, authorization, transaction and consistency boundaries are unchanged.
- Lint results never reveal documents or link targets the actor cannot read. Missing, deleted and inaccessible link targets are one indistinguishable unresolved state. Names of missing configured items are shown only to actors who can read the collection.
- Audit evidence is aggregate, access-controlled and minimized: no content, excerpts, locations, raw configuration or requests, or protected target metadata. An audit failure never changes a lint or write outcome and appears only in correlated operator logs.

## Required test layers

Unit tests for every rule and code; create and update rejection before persistence; rollback and no-side-effect tests; authorization and non-disclosure tests for links and collections; hierarchy and global-index fixtures; Markdown/ProseMirror round trips of the metadata block; MCP discovery on `/mcp`; compatibility tests for unconfigured and `read_only` collections.

## Out of scope for the fork's code

Image build, publication, deployment and rollout belong to the operator.
