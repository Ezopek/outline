## Ezopek Outline fork

This is an operator-maintained Outline fork for deterministic Wiki linting in the built-in MCP server. The fork contract (baseline, policy model, issue codes, enforcement and disclosure rules) is [`docs/wikilint.md`](docs/wikilint.md); `server/tools/README.md` summarizes the roadmap. Upstream documentation remains useful technical reference, but does not define this fork's product policy.

## Delivery with Paperclip

- Product direction, stages and decisions live in the product record in the operator's internal wiki. Work arrives as Paperclip issues.
- `ezop` is the trunk. It takes changes only through pull requests with `gate` and `xreview` green, on branches named `<ISSUE-ID>-<slug>`. No direct pushes.
- Run fast local checks and the tests for what you changed. Do not run the full gate or the visual suite locally; CI runs the full gate on every pull request.
- Only the operator builds, publishes and deploys the image. Implementation, publication, deployment and rollout are separate approval boundaries.
- Older workflow text (BMAD loop, coordinator, direct pushes, long-lived feature branches) does not apply.

## Policy

- Target `v1.10.1^{}` at commit `4a5a616a21be800257dc11cef4263d0dd0412156`.
- Do not merge or rebase linting work onto `upstream/main`. Evaluate each upstream fix as a separate, explicit backport with its own tests.
- Keep linting deterministic. Do not invoke an LLM or perform semantic classification.
- Preserve existing authentication, authorization, transaction, and information-disclosure boundaries.
- Keep workspace-specific schemas and document IDs in server-side configuration; never hard-code private Wiki identifiers into reusable source or MCP tool descriptions.
- Do not add incidental notes; fork documentation is deliberate and short.

## Where things are

- Fork contract: `docs/wikilint.md`
- Lint engine: `server/wikiLint/`
- Fork roadmap summary: `server/tools/README.md`
- Built-in MCP tools: `server/tools/`
- Upstream architecture reference: `docs/ARCHITECTURE.md`

## Running and verifying

- Use the Yarn version declared by the checked-out baseline.
- Prefer targeted Vitest files while iterating. Run broad suites only when their scope is justified.
- DB-backed server tests need the PostgreSQL named in `.env.test`. Run `scripts/test-db.sh ensure` before them: it is idempotent, installs PostgreSQL 14 on first use where none is running, applies migrations, and leaves the server running. Without the database Vitest hangs instead of failing, so do not wait on a silent run. Before a broad run (`yarn test:wikilint`) run `scripts/test-db.sh reset` instead: it drops, recreates and migrates the database, so the run does not depend on rows that earlier runs left behind, and it refuses while another session is connected. `ensure` is enough for other targeted runs; when one fails on rows it did not create, run `reset` and repeat it.
- Run the relevant formatting, lint, type-check, and targeted test commands declared in `package.json` before presenting implementation as complete.
- Broad verification of the linting surface: `yarn test:wikilint`. It runs the server project with `--maxWorkers=2` over `server/wikiLint`, `server/tools`, `server/queues` and `server/routes/mcp`; without the worker cap, parallel DB-backed files exhaust the test PostgreSQL connections.
- Keep tests collocated with the code they cover; do not create new test directories.

## Conventions that differ from defaults

- Follow the checked-out baseline's TypeScript configuration; do not claim full strict mode where `tsconfig.json` does not enable it.
- Implement one reusable lint engine shared by write enforcement and read-only lint tools.
- Validate `update_document` against the fully projected post-edit document, not only the incoming fragment.
- Return stable machine-readable issue codes. Errors block enforced MCP writes; warnings do not.
- Failed linting must not persist partial state or externally visible side effects.
- Unconfigured and `read_only` collections retain upstream write behavior; an invalid collection policy in an actor-readable lint scope is a System Failure, never clean or not evaluated.
- Never reveal inaccessible link targets or document metadata through lint results.
- In ProseMirror `toDOM`, sanitize user-controlled `href` and `src` values with `sanitizeUrl()`.

## Known pitfalls

- `v1.10.1` is an annotated tag: `9686f7264506a910ed87a4ad8704bafd361a3393` is the tag object; `4a5a616a21be800257dc11cef4263d0dd0412156` is the source commit.
- Tests against newer `upstream/main` do not validate the `v1.10.1` implementation.
- Do not mix the post-`v1.10.1` patch-edit fix into the first linting change.
