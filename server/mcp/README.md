This directory contains the MCP server. The HTTP entry point is `server/routes/mcp`.

- `tools/` – the tools that MCP clients can call.
- `skills/` – the skills that are served with the skills extension (`skills/list`, `skills/get`).

Each tool is a self-contained unit of functionality that can be invoked by the MCP client to perform a specific task. To test the MCP with Claude in development make sure to run with the following command to ensure that the MCP server trusts the mkcert root CA certificate.

```bash
NODE_EXTRA_CA_CERTS=$(mkcert -CAROOT)/rootCA.pem claude
```

## Fork roadmap: deterministic Wiki linting

The binding fork contract (policy model, issue codes, enforcement and disclosure rules) is [`docs/wikilint.md`](../../docs/wikilint.md).

### Goal

Extend Outline's built-in MCP server with deterministic document and Wiki
linting. All MCP clients must receive the same tools and hard validation through
the existing standard `/mcp` endpoint. The design must not depend on any
particular client, a local skill, or client-side composition with a second MCP
server.

The linter is ordinary program logic. It must not invoke an LLM, perform semantic
classification, or judge whether prose is factually or logically appropriate.

### Selected version baseline

Implementation targets the upstream release recorded in `FORK.md` (release, source
commit and tag object), not `upstream/main`.

Upstream stable releases enter `ezop` as a merge commit following `FORK.md`; urgent
single fixes between releases stay backports with their own tests. Never merge or
rebase onto `upstream/main`. Tests against another revision do not validate this
baseline.

### MCP tools and enforcement

Create one reusable lint engine and call it from:

- `create_document`, before persistence;
- `update_document`, against the fully projected post-edit document before
  persistence;
- a new read-only `lint_document` tool; and
- a new read-only `lint_wiki` tool, optionally accepting a collection ID.

Create and update enforcement applies only when the post-operation collection's
policy enforces writes or its configuration entry is invalid. Other collections
keep upstream write behavior.

`update_document` supports `replace`, `append`, `prepend`, and `patch`. Validation
must inspect the complete resulting title and body after applying the requested
edit with Outline's own transformation semantics. Linting only the incoming text
fragment is incorrect. A failed lint must not partially save the document or
leave externally visible side effects.

`update_document` also takes an optional integer `expectedRevision`, the
document's revision from `fetch`, or from a `create_document` or
`update_document` response (`revision`). It works in every edit mode and on both
write paths. When it differs from the current revision, nothing is persisted and
the tool returns an `isError` result whose text is
`{"error":{"id":"document_conflict","currentRevision":<n>}}`; re-read and retry.
The comparison runs under the document's row lock, in the write's own
transaction. Without it the write is unconditional, as before. The revision rises
whenever the persisted content changes, including collaborative-editor saves
whose Markdown is identical, so a conflict does not always mean the text differs.
An HTML `create_document` reports no `revision`, because that document is loaded
after its commit; call `fetch` for it.
Limit: the guard detects changes saved by guarded writers and by writes that
saved a different revision. Two unguarded writers racing in the same window can
both save the same revision number (upstream behavior, unchanged), so a guarded
client cannot tell their writes apart.

Errors block MCP create and update operations into collections whose policy
enforces writes. Warnings are returned but do not block writes. Tool responses
use stable machine-readable issue codes rather than requiring clients to parse
prose. For example, a rejected enforced write returns this first content block
(illustrative only; `server/wikiLint/core/registry.ts` and `contracts.ts` define
the exact codes, locations, and response shapes):

```json
{
  "success": false,
  "validation": {
    "status": "rejected",
    "policySchemaVersion": 1,
    "policyFingerprint": "sha256:<64 lowercase hex digits>",
    "errors": [
      {
        "code": "REQUIRED_METADATA_FIELD_MISSING",
        "severity": "error",
        "message": "A required metadata field is missing.",
        "location": { "documentId": "document-id" }
      }
    ],
    "warnings": [],
    "systemFailures": []
  }
}
```

`policySchemaVersion` and `policyFingerprint` appear only when the actor can read the write's post-operation collection.

Tool handlers remain responsible for existing authentication and authorization.
Lint tools must never expose documents or link targets that the authenticated
actor cannot read.

### Initial deterministic rules

The first implementation should support only mechanically verifiable rules:

1. **Document structure**
   - required sections and their order;
   - allowed heading levels;
   - required metadata fields;
   - field syntax, including `Last verified: YYYY-MM-DD`;
   - explicitly forbidden or unsupported Markdown structures.
2. **Internal links**
   - resolve Outline document links by supported ID or URL identifier;
   - report missing, deleted, and inaccessible targets as one indistinguishable
     unresolved state, without leaking target metadata;
   - leave anchor validation for a later increment unless it is implemented
     without fuzzy matching.
3. **Technical hierarchy integrity**
   - dangling parent IDs;
   - cycles;
   - published documents missing from the collection structure;
   - structurally inconsistent cross-collection parent relationships.
4. **Configured global indexes**
   - verify that one configured surface document directly links to every
     explicitly configured global index document ID;
   - do not infer which documents ought to be global indexes.

Document placement is not a semantic lint rule. The linter must not decide
whether a document logically belongs under a particular parent.

### Templates and visible metadata

Use Outline templates to produce canonical document shapes. Validation checks the
resulting document, so using a template is not by itself proof of validity. A
future tool schema may expose a deterministic `documentType` that selects a
configured template and structural schema.

Prefer a visible Markdown section that survives Outline's Markdown/ProseMirror
round trip, for example:

<!-- Keep `* `: Outline emits plain bullet-list markers as `* `, and the formatter would rewrite them to `- `. -->
<!-- prettier-ignore -->
```markdown
## Document metadata

* Status: Active
* Last verified: 2026-09-20
* Authority: Repository
```

Do not assume YAML front matter has special semantics or stable round-trip
behavior in Outline. Supporting front matter requires an explicit round-trip test
through the actual editor conversion pipeline.

### Explicit non-goals for the first implementation

- semantic validation of parent/category placement;
- detecting whether prose is English;
- judging whether a page points to the correct authority;
- secret or private-payload scanning;
- deciding whether a `_misses` entry describes a real incident;
- onboarding-specific hash validation;
- requiring one `_log` entry per MCP mutation;
- any LLM-backed lint rule.

A logical Wiki change batch may contain several MCP calls, while one call may be
an incidental edit. The MCP server cannot infer that boundary reliably, so batch
logging is not a create/update hook in this phase. A later design may add explicit
`begin_wiki_batch` and `finish_wiki_batch` operations.

### Enforcement boundary

The first implementation enforces hard linting only in built-in MCP
`create_document` and `update_document`. Writes made through the UI or direct API
remain possible and are detected by `lint_wiki`; they are not blocked. Moving the
lint engine into `documentCreator` or `documentUpdater` would affect every editor
and integration and requires a separate decision because of the larger blast
radius.

### Configuration

Keep the lint engine generic. Workspace- or collection-specific schemas,
templates, the surface document ID, and required global index IDs must be supplied
through deterministic server-side configuration. Do not hard-code private
workspace identifiers into reusable source or expose them in tool descriptions.

Configuration errors must fail closed for MCP create and update operations into
a collection whose configuration entry is invalid and report a distinct
machine-readable System Failure. Unconfigured and `read_only` collections must
retain upstream write behavior.

### Required tests

The binding test layers are listed in [`docs/wikilint.md`](../../docs/wikilint.md). At minimum they include:

- unit tests for every lint rule and stable issue code;
- create tests proving invalid input is rejected before persistence;
- update tests for `replace`, `append`, `prepend`, and `patch` against the complete
  projected document;
- rollback/no-side-effect tests for failed writes;
- authorization tests for cross-document and broken-link checks;
- collection tests covering valid links, broken links, dangling parents, cycles,
  and required direct surface links;
- Markdown/ProseMirror round-trip tests for the canonical metadata block;
- MCP discovery tests proving the new tools appear on the same `/mcp` endpoint;
- compatibility tests proving unconfigured and `read_only` collections retain
  upstream write behavior.

Implementation is not deployment approval. Build, migration, rollback, and live
acceptance must be handled separately against the selected Outline revision.

## `search_lines`: literal line search

A read-only tool (same scope as `list_documents`, so existing read-only keys
get it unchanged) that finds literal text in published pages and returns the
matching lines with context in one call.

- Input: `query` (2–200 characters, literal, case-insensitive, never a
  pattern), optional `collectionId` and/or `documentId` (the page and its
  subtree), `includeHidden` (see below), `excludeDocumentIds` (up to 50 pages, each left out together with
  all its descendants; ids that are unreadable or missing are ignored, so the
  response does not reveal them; paging stays stable), `includeArchived`, `contextLines` (default 2, max 10),
  `offset`/`limit` (default 20, max 50) and `maxMatchesPerDocument`
  (default 10, max 50). Each returned line is cut to about 400 characters
  around the match.
- Output: JSON `{ results, nextOffset? }`; each result holds the page `id`,
  `title`, `url`, `matches` (`{ line, text, before[], after[] }`) and a
  `truncated` flag. There is no total count. `nextOffset` is the position of
  the next unexamined page in a stable order; pass it as `offset` to continue,
  and its absence means the scan is complete. One call examines at most 250
  candidate pages, so a rare query may need several calls.
- Candidates come from the same authorization path as `list_documents`
  (`searchForUser`), and every page also passes the `read` policy.
- Line numbers count the lines of the markdown that `fetch` returns. Matching
  runs on that markdown, not on the `text` column, which is deprecated and not
  guaranteed to equal it.

Use it instead of `list_documents` + `fetch` when you need the exact line, such
as a value, a command or a setting, rather than the page, or when the text only
occurs inside a path or a link URL, which `list_documents` (word-based search)
does not index. Use `list_documents` to find pages by topic, and `fetch` for
the whole page.

## Pages hidden from search by default

`MCP_SEARCH_HIDDEN_DOCUMENT_IDS` (server environment, comma-separated page
UUIDs, at most 50; an invalid entry stops startup) names pages that
`search_lines` and the `query` branch of `list_documents` leave out together
with their whole subtree, archived pages included. Both tools take
`includeHidden` (default false); `true` searches those pages too. Hiding is an
`id notIn` filter inside the search query, so scanning is spent on visible
pages only, unlike `excludeDocumentIds`, which is skipped while scanning.
Responses carry no count or flag of hidden matches. Edge-case decisions:

- **K1 scope.** A `search_lines` `documentId` that is a hidden root or lies in a
  hidden subtree is searched without `includeHidden`, with nothing hidden for
  that call. A `documentId` above a hidden root still hides it. `collectionId`
  never un-hides. `list_documents` has no `documentId`.
- **K2 browsing.** `list_documents` without `query`, `list_collection_documents`
  and `fetch` are unchanged.
- **K3 change.** A new root needs a restart; pages added under, moved under or
  moved out of a root are hidden or shown from the next call.
- **K4 ID query.** `list_documents` with a `query` that is the id or urlId of a
  hidden page does not return it, also not as the exact match; `fetch` opens it.
- **K5 archived.** Archived pages in a hidden subtree are hidden;
  `includeArchived` acts independently.
- **K6 unreadable root.** Only roots the caller can read are expanded. A missing
  or unreadable root hides nothing, and the response equals the one without the
  configuration. A page the caller can read through its own membership stays
  visible.
- **K7 paging.** With unchanged wiki and the same parameters each matching
  visible page appears exactly once. An `offset` is valid only with the same
  parameters, `includeHidden` included.
- **K8 unconfigured.** With the variable empty no filter is built, and responses
  and `nextOffset` are identical to before; `includeHidden` changes nothing.

Only these two search tools are affected, not the web UI or the REST API.
