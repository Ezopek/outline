# Fork notes

This repository is a fork of Outline. `ezop` is the fork trunk: changes land there through
pull requests that pass the `gate` workflow (`.github/workflows/gate.yml`) and `xreview`.
Upstream's `main` is the upstream-reference lineage and is not part of this guidance;
never update, rename, force-push or merge into it.

## Upstream baseline

Upstream stable releases enter the trunk as one merge commit on the fixed `ezop` branch.
The trunk and upstream history are never rebased, squashed or rewritten. A sync branch
starts with one merge commit whose parents are the `ezop` head and the release commit;
conflicts are resolved in that commit, and each carry that needs more than a conflict
resolution is adapted or retired in its own commit after it. Only stable releases are
synced, not upstream's development branch. Urgent single fixes between releases stay
separate backports with their own tests.

Current stable baseline: upstream release `v1.13.0`, commit
`f1f5fd364842916af8c4996c75ee3bed3b30aad4` (tag object
`a5eed6dfb725806a9e6f4b5858b7d0b3a8c8cc25`). The sync PR moves this to the new release
(`git rev-parse v<X>^{}` is the commit, `git rev-parse v<X>` the tag object).

## Sync procedure

Review sees only the fork's delta through a long-lived mirror branch, `upstream-release`,
which always points at the commit of the current upstream release. A sync PR is opened
against it: the release commit is a parent of the sync head, so the PR diff is exactly the
fork's change relative to that release, and `gate` runs on it (its pull request trigger has
no base filter).

1. **Delegate step: create or move the mirror.** Agents never push it.

   ```sh
   git remote add upstream git@github.com:outline/outline.git   # once
   git fetch upstream tag v<X> --no-tags
   REL=$(git rev-parse "v<X>^{}")
   git push origin "$REL:refs/heads/upstream-release"                # first creation
   git push --force-with-lease origin "$REL:refs/heads/upstream-release"  # later moves
   ```

2. **Sync branch** (agent), branch name `<ISSUE-ID>-<slug>`:

   ```sh
   git fetch origin ezop upstream-release
   git switch -c <ISSUE-ID>-<slug> origin/ezop
   git merge --no-ff --no-commit origin/upstream-release
   # resolve conflicts, keeping every carried behaviour below
   git commit -m "chore: merge upstream release v<X>"
   ```

   Then adapt or retire carries in separate commits, and update the baseline above in the
   last one. Nothing else restates the version: other documents point here.

3. **Review PR** (agent): `gh pr create --base upstream-release`. CI runs the full gate on it;
   run only the fast checks locally. `xreview` reviews `git diff origin/upstream-release...HEAD`.

4. **Delegate step: land on `ezop`.** `ezop` takes changes only through a pull request, so
   once the review PR is approved the delegate opens a second PR from the same head with
   base `ezop` (`gh pr create --base ezop --head <branch>`), waits for `gate` and `xreview`
   on it, and merges it with the merge-commit method (`gh pr merge --merge <PR>`; the
   `ezop` ruleset allows it). A rebase merge would flatten the merge commit, so it is never
   used for a sync. Then close the review PR unmerged. Agents never merge a sync.

   The PR merge adds one more merge commit on top (parents: `ezop` and the sync head); the
   release merge from step 2, whose parents are the old `ezop` head and the release commit,
   enters `ezop` unchanged as an ancestor of it. The fork delta is reviewed once, on the
   review PR; the landing PR carries the identical head commit, and its `xreview` is a
   formal check of that same commit, not a second review of the release's changes.

## Carried behaviours

Behaviours this fork carries on top of upstream. At a sync, retire an entry once its
retirement condition holds, and remove only that carry's changes and tests. The listed
files are the main ones; many are shared with upstream code, so do not delete them wholesale.

- **Wiki-lint engine and read-only tools.** Deterministic lint of Wiki documents against a
  server-side collection policy. Contract: `docs/wikilint.md`. Files: `server/wikiLint/`,
  `server/mcp/tools/wikiLint.ts`. Retire when upstream ships an equivalent lint with the same
  issue codes (not expected). Test support that goes with it: `server/test/McpInProcess.ts`
  (SDK v2 ships no in-memory client) and the `typescript5` alias that
  `server/wikiLint/core/boundary.test.ts` reads, as TypeScript 7 has no JavaScript API.
- **Write-policy enforcement in the MCP write path.** `create_document` and
  `update_document` run the engine against the fully projected post-edit document in
  `enforced` collections; errors block the write, with no partial state. Files:
  `server/mcp/tools/documents.ts`, `server/mcp/tools/collections.ts`, `server/mcp/tools/templates.ts`,
  `server/mcp/tools/comments.ts`, `server/mcp/tools/attachments.ts`. Retire with the engine.
- **`search_lines`.** Literal line search tool. Files: `server/mcp/tools/searchLines.ts`,
  `server/mcp/tools/fetch.ts`. Retire when upstream offers an equivalent literal line search.
- **Pages hidden from MCP search by default.** `MCP_SEARCH_HIDDEN_DOCUMENT_IDS` and the
  `includeHidden` parameter of `search_lines` and the `query` branch of `list_documents`.
  Files: `server/env.ts`, `server/utils/hiddenDocumentIds.ts`, `server/mcp/hiddenDocuments.ts`,
  `server/mcp/tools/searchLines.ts`, `server/mcp/tools/documents.ts`. Retire when upstream
  offers an equivalent default exclusion.
- **`/mcp` input limits and request context.** `MCP_MAX_TOOL_INPUT_ELEMENTS` (100, set on
  upstream's `maxToolInputElements`) and the other input bounds, the request timeout, the
  audit attribution and request ID in the auth extra, and the abort of the SDK request when
  the client goes away. Files: `server/mcp/index.ts`, `server/routes/mcp/index.ts`,
  `server/routes/mcp/audit.test.ts`, `server/routes/mcp/requestTimeout.test.ts`,
  `server/routes/mcp/index.inputBounds.test.ts`. Retire when upstream bounds the same
  inputs at least as tightly.
- **The `gate` workflow and publication safeguards.** `gate.yml` replaces the upstream suite
  (`ci.yml`, manual only) on pull requests; workflows that publish are guarded to
  `outline/outline`. Files: `.github/workflows/gate.yml`, `.github/workflows/ci.yml`,
  `.github/workflows/codeql-analysis.yml`, `scripts/publication-safeguards.test.py`. Retire
  never; re-apply the guards to every upstream workflow a release adds or changes.

## Dependency resolutions

`package.json` `resolutions` entries and the direct pins added to clear Dependabot alerts.
Check each one after a sync and drop it when its condition holds.

- `semver@npm:~7.5.4` → `^7.8.6` (ReDoS in range parsing). `@rushstack/node-core-library@4.0.2`
  pins `~7.5.4`. Drop when `@rushstack/node-core-library` requires `semver` ≥ 7.8.6.
- `ws@npm:~8.17.1` → `^8.21.0`. `engine.io-client` and `socket.io-adapter` pin `~8.17.1`. Drop
  when both require `ws` ≥ 8.23.0.
- `minimatch@npm:9.0.1` → `9.0.9`. `editorconfig` requests `9.0.1`. Drop when `editorconfig`
  requires `minimatch` ≥ 11.0.8. `minimatch` 9.x (`glob` 10, `editorconfig`, `@swc/cli`) and 10.x
  (`glob` 11, `workbox-build`) remain in `yarn.lock`: they are present in the production install
  through `@bull-board/koa` → `@ladjs/koa-views` → `pretty` → `js-beautify`, but only its CLI
  loads them, not the library call `pretty` makes, and the rest are build tools. Fixing them needs
  a major bump of the parents (see the triage on EZO-1691).
- Direct bumps: `vite` `~8.3.7`, `ws` `^7.5.14`, `terser` `^5.51.3`, `rimraf` `^6.1.5`. Keep the floor as long as
  it is the fixed release.

Removed as obsolete: `ip-address@npm:10.1.0` (no `ip-address` left in `yarn.lock` after
`socks` was updated).
