import env from "@server/env";
import { Document, type User } from "@server/models";
import { can } from "@server/policies";

/**
 * Lists the ids of a page and all of its descendants.
 *
 * @param document - the root page.
 * @param includeArchived - whether archived descendants are included.
 * @returns the ids, root first.
 */
export async function subtreeIds(document: Document, includeArchived: boolean) {
  const children = await document.findAllChildDocumentIds(
    includeArchived ? undefined : { archivedAt: null }
  );
  return [document.id, ...children];
}

/**
 * Ids of the pages the MCP search tools leave out by default for a caller: each
 * configured root the caller can read, with its whole subtree, archived pages
 * included. A root that is missing or unreadable hides nothing.
 *
 * @param user - the caller.
 * @param scopeDocumentId - the id of the page the search is narrowed to, if
 * any. When it lies in the hidden set the scope is searched and nothing is
 * hidden.
 * @returns the ids to filter out; empty when nothing is configured.
 */
export async function hiddenDocumentIds(
  user: User,
  scopeDocumentId?: string
): Promise<string[]> {
  const hidden = new Set<string>();
  for (const id of env.MCP_SEARCH_HIDDEN_DOCUMENT_IDS ?? []) {
    const root = await Document.findByPk(id, { userId: user.id });
    if (root && can(user, "read", root)) {
      for (const hiddenId of await subtreeIds(root, true)) {
        hidden.add(hiddenId);
      }
    }
  }
  return scopeDocumentId && hidden.has(scopeDocumentId) ? [] : [...hidden];
}
