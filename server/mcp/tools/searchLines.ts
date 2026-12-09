import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";
import { Collection, Document, type User } from "@server/models";
import { combineFilters } from "@server/models/helpers/Filters";
import { authorize, can } from "@server/policies";
import SearchProviderManager from "@server/utils/SearchProviderManager";
import type { Filter } from "@shared/helpers/FilterHelper";
import AuthenticationHelper from "@shared/helpers/AuthenticationHelper";
import { SortFilter, DirectionFilter } from "@shared/types";
import { hiddenDocumentIds, subtreeIds } from "../hiddenDocuments";
import { presentDocument } from "./documents";
import { error, getActorFromContext, pathToUrl, withTracing } from "../util";

/** Candidate pages loaded from the database per round trip. */
const BATCH_SIZE = 50;

/** Most candidate pages examined by one call, so a rare query stays bounded. */
const MAX_SCANNED_PER_CALL = 250;

/** Width of the window kept around a match in a returned line. */
const WINDOW = 400;

type LineMatch = {
  line: number;
  text: string;
  before: string[];
  after: string[];
};

/**
 * Cuts a line to at most `WINDOW` characters, centered on `matchIndex` when
 * given and anchored at the start otherwise. Cut sides are marked with "…".
 *
 * @param line - the full line.
 * @param matchIndex - index of the match in the line, if any.
 * @param matchLength - length of the match.
 * @returns the possibly shortened line.
 */
export function windowLine(
  line: string,
  matchIndex = 0,
  matchLength = 0,
): string {
  if (line.length <= WINDOW) {
    return line;
  }
  const center = matchIndex + Math.floor(matchLength / 2);
  const start = Math.max(
    0,
    Math.min(center - Math.floor(WINDOW / 2), line.length - WINDOW),
  );
  const end = Math.min(line.length, start + WINDOW);
  return `${start > 0 ? "…" : ""}${line.slice(start, end)}${
    end < line.length ? "…" : ""
  }`;
}

/**
 * Finds the lines of a markdown text that contain the query, as a literal and
 * case-insensitive substring. Line numbers are 1-based and count the lines of
 * the text as given.
 *
 * @param markdown - the document markdown, as returned by `fetch`.
 * @param query - the literal text to find.
 * @param contextLines - number of lines of context on each side.
 * @param maxMatches - the most matches to return.
 * @returns the matches and whether more matched than were returned.
 */
export function findLineMatches(
  markdown: string,
  query: string,
  contextLines: number,
  maxMatches: number,
): { matches: LineMatch[]; truncated: boolean } {
  const lines = markdown.split("\n");
  const needle = query.toLowerCase();
  const matches: LineMatch[] = [];
  let truncated = false;

  for (let i = 0; i < lines.length; i++) {
    const index = lines[i].toLowerCase().indexOf(needle);
    if (index === -1) {
      continue;
    }
    if (matches.length >= maxMatches) {
      truncated = true;
      break;
    }
    matches.push({
      line: i + 1,
      text: windowLine(lines[i], index, needle.length),
      before: lines
        .slice(Math.max(0, i - contextLines), i)
        .map((l) => windowLine(l)),
      after: lines.slice(i + 1, i + 1 + contextLines).map((l) => windowLine(l)),
    });
  }

  return { matches, truncated };
}

/**
 * Registers the read-only "search_lines" MCP tool, available under the same
 * scope as "list_documents".
 *
 * @param server - the MCP server instance to register on.
 * @param scopes - the OAuth scopes granted to the access token.
 */
export function searchLinesTool(server: McpServer, scopes: string[]) {
  if (!AuthenticationHelper.canAccess("documents.list", scopes)) {
    return;
  }

  server.registerTool(
    "search_lines",
    {
      title: "Search lines",
      description:
        "Finds literal text (case-insensitive, no patterns) in published documents and returns the matching lines with surrounding context, in one call. Unlike list_documents it also finds text that only appears in a path or in a link URL, and it needs no follow-up fetch. Line numbers refer to the markdown returned by fetch. Some pages chosen by the server administrator, with their subpages, are hidden from results by default; set includeHidden to true to search them too. Pass excludeDocumentIds to leave out pages together with all their descendants. Pages are examined in a stable order; when nextOffset is present, call again with it as offset to continue.",
      annotations: {
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        readOnlyHint: true,
      },
      inputSchema: {
        query: z
          .string()
          .min(2)
          .max(200)
          .describe("The literal text to find, 2 to 200 characters."),
        collectionId: z
          .string()
          .optional()
          .describe("Only search documents in this collection."),
        documentId: z
          .string()
          .optional()
          .describe("Only search this document and its child documents."),
        includeArchived: z
          .boolean()
          .optional()
          .describe(
            "Whether to include archived documents. Defaults to false.",
          ),
        includeHidden: z
          .boolean()
          .optional()
          .describe("Also search pages hidden by default. Default false."),
        excludeDocumentIds: z
          .array(z.string())
          .max(50)
          .optional()
          .describe(
            "Documents to leave out, each together with all of its descendant documents. Ids you cannot read or that do not exist are ignored. Default: none.",
          ),
        contextLines: z.coerce
          .number()
          .int()
          .min(0)
          .max(10)
          .optional()
          .describe("Lines of context before and after a match. Default 2."),
        offset: z.coerce
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Position among candidate documents. Default 0."),
        limit: z.coerce
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Most documents with matches to return. Default 20."),
        maxMatchesPerDocument: z.coerce
          .number()
          .int()
          .min(1)
          .max(50)
          .optional()
          .describe("Most matching lines per document. Default 10."),
      },
    },
    withTracing(
      "search_lines",
      async (
        {
          query,
          collectionId,
          documentId,
          includeArchived,
          includeHidden,
          excludeDocumentIds,
          contextLines,
          offset,
          limit,
          maxMatchesPerDocument,
        },
        extra,
      ) => {
        try {
          const user: User = getActorFromContext(extra);
          if (query.trim().length < 2) {
            return error("query must contain at least 2 non-space characters");
          }
          const context = contextLines ?? 2;
          const pageLimit = limit ?? 20;
          const maxMatches = maxMatchesPerDocument ?? 10;
          let position = offset ?? 0;

          // Published pages only; authorization stays in the search provider.
          const filters: Filter[] = [
            { field: "publishedAt", operator: "isNotNull" },
          ];
          if (!includeArchived) {
            filters.push({ field: "archivedAt", operator: "isNull" });
          }
          if (collectionId) {
            const collection = await Collection.findByPk(collectionId, {
              userId: user.id,
            });
            authorize(user, "readDocument", collection);
            filters.push({
              field: "collectionId",
              operator: "eq",
              value: collectionId,
            });
          }
          let scopeId: string | undefined;
          if (documentId) {
            const root = await Document.findByPk(documentId, {
              userId: user.id,
              rejectOnEmpty: true,
            });
            authorize(user, "read", root);
            scopeId = root.id;
            filters.push({
              field: "id",
              operator: "in",
              value: await subtreeIds(root, !!includeArchived),
            });
          }
          // Pages hidden by the server configuration are filtered in the query
          // for callers who can read their roots, so scanning is spent on
          // visible pages only. A scope inside the hidden set is searched.
          if (!includeHidden) {
            const hidden = await hiddenDocumentIds(user, scopeId);
            if (hidden.length > 0) {
              filters.push({ field: "id", operator: "notIn", value: hidden });
            }
          }
          // Exclusion roots go through the same read check as the search;
          // one the caller cannot read or that is missing is ignored, so the
          // response is the same as for a readable page without matches. Excluded
          // pages are skipped while scanning, not filtered out, so candidate
          // offsets do not depend on the exclusion.
          const excluded = new Set<string>();
          for (const id of new Set<string>(excludeDocumentIds ?? [])) {
            const root = await Document.findByPk(id, { userId: user.id });
            if (root && can(user, "read", root)) {
              for (const excludedId of await subtreeIds(root, true)) {
                excluded.add(excludedId);
              }
            }
          }
          const filter = combineFilters(filters);

          const provider = SearchProviderManager.getProvider();
          const results: {
            document: Record<string, unknown>;
            matches: LineMatch[];
            truncated: boolean;
          }[] = [];
          let scanned = 0;
          let exhausted = false;

          scan: while (scanned < MAX_SCANNED_PER_CALL) {
            const batch = await provider.searchForUser(user, {
              filter,
              sort: SortFilter.CreatedAt,
              direction: DirectionFilter.ASC,
              offset: position,
              limit: Math.min(BATCH_SIZE, MAX_SCANNED_PER_CALL - scanned),
            });
            const candidates = batch.results.map((r) => r.document);
            if (candidates.length === 0) {
              exhausted = true;
              break;
            }

            for (const doc of candidates) {
              position += 1;
              scanned += 1;
              if (!excluded.has(doc.id) && can(user, "read", doc)) {
                // The same markdown `fetch` returns, so line numbers agree.
                const { text } = await presentDocument(doc, {
                  includeData: false,
                  includeText: true,
                });
                const { matches, truncated } = findLineMatches(
                  typeof text === "string" ? text : "",
                  query,
                  context,
                  maxMatches,
                );
                if (matches.length > 0) {
                  results.push({
                    document: pathToUrl(user.team, {
                      id: doc.id,
                      title: doc.title,
                      url: doc.path,
                    }),
                    matches,
                    truncated,
                  });
                  if (results.length >= pageLimit) {
                    break scan;
                  }
                }
              }
            }
          }

          // After the last candidate there is nothing left to continue from.
          if (!exhausted) {
            const next = await provider.searchForUser(user, {
              filter,
              sort: SortFilter.CreatedAt,
              direction: DirectionFilter.ASC,
              offset: position,
              limit: 1,
            });
            exhausted = next.results.length === 0;
          }

          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify({
                  results,
                  ...(exhausted ? {} : { nextOffset: position }),
                }),
              },
            ],
          };
        } catch (message) {
          return error(message);
        }
      },
    ),
  );
}
