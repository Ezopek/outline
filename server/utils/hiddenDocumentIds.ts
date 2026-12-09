/** Most page ids the MCP search hiding list may hold. */
export const MAX_HIDDEN_DOCUMENT_IDS = 50;

/**
 * Parses the comma-separated `MCP_SEARCH_HIDDEN_DOCUMENT_IDS` value: entries
 * are trimmed, empty entries skipped and duplicates merged. Entries are not
 * checked here; the environment validation rejects anything that is not a UUID
 * or exceeds the maximum count.
 *
 * @param value - the raw environment value.
 * @returns the distinct entries in first-seen order, or undefined when none.
 */
export function parseHiddenDocumentIds(
  value: string | undefined
): string[] | undefined {
  const ids = [
    ...new Set(
      (value ?? "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
    ),
  ];
  return ids.length ? ids : undefined;
}
