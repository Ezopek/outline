import {
  buildCollection,
  buildDocument,
  buildUser,
} from "@server/test/factories";
import { getTestServer } from "@server/test/support";
import { buildOAuthUser, callMcpTool } from "@server/test/McpHelper";
import { findLineMatches, windowLine } from "./searchLines";

const server = getTestServer();

type Match = { line: number; text: string; before: string[]; after: string[] };
type Page = {
  document: { id: string; title: string; url: string };
  matches: Match[];
  truncated: boolean;
};
type Payload = { results: Page[]; nextOffset?: number };

async function search(
  accessToken: string,
  args: Record<string, unknown>,
): Promise<Payload & { raw: string }> {
  const res = await callMcpTool(server, accessToken, "search_lines", args);
  const raw = res?.result?.content?.[0]?.text ?? "";
  if (res?.result?.isError) {
    throw new Error(raw);
  }
  return { ...(JSON.parse(raw) as Payload), raw };
}

/** Follows nextOffset until the scan is exhausted. */
async function searchAll(
  accessToken: string,
  args: Record<string, unknown>,
): Promise<{ pages: Page[]; calls: number; maxLength: number }> {
  const pages: Page[] = [];
  let offset: number | undefined = 0;
  let calls = 0;
  let maxLength = 0;
  while (offset !== undefined) {
    const payload = await search(accessToken, { ...args, offset });
    pages.push(...payload.results);
    maxLength = Math.max(maxLength, payload.raw.length);
    offset = payload.nextOffset;
    calls += 1;
  }
  return { pages, calls, maxLength };
}

async function fetchMarkdown(accessToken: string, id: string) {
  const res = await callMcpTool(server, accessToken, "fetch", {
    resource: "document",
    id,
  });
  return res?.result?.content?.[1]?.text ?? "";
}

describe("windowLine and findLineMatches", () => {
  it("keeps short lines and cuts long ones around the match", () => {
    expect(windowLine("short")).toBe("short");
    const long = `${"a".repeat(1000)}NEEDLE${"b".repeat(1000)}`;
    const cut = windowLine(long, 1000, 6);
    expect(cut).toContain("NEEDLE");
    expect(cut.length).toBeLessThanOrEqual(402);
  });

  it("matches literally and case-insensitively", () => {
    const { matches } = findLineMatches("a.b\naxb\nA.B", "a.b", 0, 10);
    expect(matches.map((m) => m.line)).toEqual([1, 3]);
  });
});

describe("search_lines", () => {
  it("returns matching lines with context and fetch line numbers", async () => {
    const { user, accessToken } = await buildOAuthUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
    });
    const document = await buildDocument({
      teamId: user.teamId,
      userId: user.id,
      collectionId: collection.id,
      text: "# Title\n\nline one\n\nThe Needle is here\n\nline three\n\nline four",
    });

    const { results, nextOffset } = await search(accessToken, {
      query: "needle",
      collectionId: collection.id,
    });

    expect(nextOffset).toBeUndefined();
    expect(results).toHaveLength(1);
    expect(results[0].document.id).toBe(document.id);
    expect(results[0].document.url).toMatch(/^https?:\/\//);
    const [match] = results[0].matches;
    const lines = (await fetchMarkdown(accessToken, document.id)).split("\n");
    expect(lines[match.line - 1]).toBe("The Needle is here");
    expect(match.text).toBe("The Needle is here");
    expect(match.before).toEqual(lines.slice(match.line - 3, match.line - 1));
    expect(match.after).toEqual(lines.slice(match.line, match.line + 2));
    expect(results[0].truncated).toBe(false);
  });

  it("finds text that only appears in a link URL or a path", async () => {
    const { user, accessToken } = await buildOAuthUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
    });
    const linked = await buildDocument({
      teamId: user.teamId,
      userId: user.id,
      collectionId: collection.id,
      text: "See [the guide](https://example.test/zzmarker-one/guide).",
    });
    const pathed = await buildDocument({
      teamId: user.teamId,
      userId: user.id,
      collectionId: collection.id,
      text: "Files live in `/srv/.hidden/zzmarker-two`.",
    });

    const { results } = await search(accessToken, {
      query: "zzmarker",
      collectionId: collection.id,
    });

    expect(results.map((r) => r.document.id).sort()).toEqual(
      [linked.id, pathed.id].sort(),
    );
  });

  it("treats % and _ literally", async () => {
    const { user, accessToken } = await buildOAuthUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
    });
    const literal = await buildDocument({
      teamId: user.teamId,
      userId: user.id,
      collectionId: collection.id,
      text: "Uses 100% of a_b here",
    });
    await buildDocument({
      teamId: user.teamId,
      userId: user.id,
      collectionId: collection.id,
      text: "Uses 1000 of axb here",
    });

    for (const query of ["100%", "a_b", "0% ", "_b"]) {
      const { results } = await search(accessToken, {
        query,
        collectionId: collection.id,
      });
      expect(results.map((r) => r.document.id)).toEqual([literal.id]);
    }
  });

  it("never returns private collections or other users' drafts", async () => {
    const { user, accessToken } = await buildOAuthUser();
    const other = await buildUser({ teamId: user.teamId });
    const privateCollection = await buildCollection({
      teamId: user.teamId,
      userId: other.id,
      permission: null,
    });
    const privateDoc = await buildDocument({
      teamId: user.teamId,
      userId: other.id,
      collectionId: privateCollection.id,
      text: "secretword in private",
    });
    const shared = await buildCollection({
      teamId: user.teamId,
      userId: other.id,
    });
    const draft = await buildDocument({
      teamId: user.teamId,
      userId: other.id,
      collectionId: shared.id,
      publishedAt: null,
      text: "secretword in draft",
    });
    const visible = await buildDocument({
      teamId: user.teamId,
      userId: other.id,
      collectionId: shared.id,
      text: "secretword in published",
    });

    const { results } = await search(accessToken, { query: "secretword" });
    const ids = results.map((r) => r.document.id);
    expect(ids).toContain(visible.id);
    expect(ids).not.toContain(privateDoc.id);
    expect(ids).not.toContain(draft.id);

    const res = await callMcpTool(server, accessToken, "search_lines", {
      query: "secretword",
      collectionId: privateCollection.id,
    });
    expect(res?.result?.isError).toBe(true);
  });

  it("excludes archived pages unless includeArchived is set", async () => {
    const { user, accessToken } = await buildOAuthUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
    });
    const live = await buildDocument({
      teamId: user.teamId,
      userId: user.id,
      collectionId: collection.id,
      text: "archword live",
    });
    const archived = await buildDocument({
      teamId: user.teamId,
      userId: user.id,
      collectionId: collection.id,
      text: "archword old",
      archivedAt: new Date(),
    });

    const byDefault = await search(accessToken, { query: "archword" });
    expect(byDefault.results.map((r) => r.document.id)).toEqual([live.id]);

    const withArchived = await search(accessToken, {
      query: "archword",
      includeArchived: true,
    });
    expect(withArchived.results.map((r) => r.document.id).sort()).toEqual(
      [live.id, archived.id].sort(),
    );
  });

  it("limits a document to the subtree of documentId", async () => {
    const { user, accessToken } = await buildOAuthUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
    });
    const parent = await buildDocument({
      teamId: user.teamId,
      userId: user.id,
      collectionId: collection.id,
      text: "treeword parent",
    });
    const child = await buildDocument({
      teamId: user.teamId,
      userId: user.id,
      collectionId: collection.id,
      parentDocumentId: parent.id,
      text: "treeword child",
    });
    await buildDocument({
      teamId: user.teamId,
      userId: user.id,
      collectionId: collection.id,
      text: "treeword elsewhere",
    });

    const { results } = await search(accessToken, {
      query: "treeword",
      documentId: parent.id,
    });
    expect(results.map((r) => r.document.id).sort()).toEqual(
      [parent.id, child.id].sort(),
    );
  });

  describe("excludeDocumentIds", () => {
    async function tree() {
      const { user, accessToken } = await buildOAuthUser();
      const collection = await buildCollection({
        teamId: user.teamId,
        userId: user.id,
      });
      const base = {
        teamId: user.teamId,
        userId: user.id,
        collectionId: collection.id,
      };
      const logs = await buildDocument({ ...base, text: "exclword logs" });
      const logChild = await buildDocument({
        ...base,
        parentDocumentId: logs.id,
        text: "exclword log child",
      });
      const logGrandchild = await buildDocument({
        ...base,
        parentDocumentId: logChild.id,
        text: "exclword log grandchild",
      });
      const keep: string[] = [];
      for (let i = 0; i < 5; i++) {
        keep.push((await buildDocument({ ...base, text: "exclword keep" })).id);
      }
      return {
        user,
        accessToken,
        collection,
        logs,
        logChild,
        logGrandchild,
        keep,
      };
    }

    it("leaves out the page and all descendants, paging completely", async () => {
      const { accessToken, collection, logs, keep } = await tree();
      const args = { query: "exclword", collectionId: collection.id, limit: 2 };
      const all = await searchAll(accessToken, args);
      expect(all.pages).toHaveLength(8);
      const excluded = await searchAll(accessToken, {
        ...args,
        excludeDocumentIds: [logs.id],
      });
      const ids = excluded.pages.map((p) => p.document.id);
      expect(ids.sort()).toEqual([...keep].sort());
      expect(excluded.calls).toBe(3);
    });

    it("behaves as before when omitted or empty", async () => {
      const { accessToken, collection } = await tree();
      const args = { query: "exclword", collectionId: collection.id, limit: 3 };
      const plain = await search(accessToken, args);
      const empty = await search(accessToken, {
        ...args,
        excludeDocumentIds: [],
      });
      expect(empty.raw).toBe(plain.raw);
      expect(plain.nextOffset).toBe(3);
    });

    it("answers alike for unreadable, missing and match-less pages", async () => {
      const { user, accessToken, collection } = await tree();
      const other = await buildUser();
      const secretCollection = await buildCollection({
        teamId: user.teamId,
        userId: other.id,
        permission: null,
      });
      const secret = await buildDocument({
        teamId: user.teamId,
        userId: other.id,
        collectionId: secretCollection.id,
        text: "nothing",
      });
      const quiet = await buildDocument({
        teamId: user.teamId,
        userId: user.id,
        collectionId: collection.id,
        text: "nothing",
      });
      const args = { query: "exclword", collectionId: collection.id };
      const reference = await search(accessToken, {
        ...args,
        excludeDocumentIds: [quiet.id],
      });
      const unreadable = await search(accessToken, {
        ...args,
        excludeDocumentIds: [secret.id],
      });
      const missing = await search(accessToken, {
        ...args,
        excludeDocumentIds: ["6f1c0b1e-2a3d-4c5e-8f90-123456789abc", "nope"],
      });
      const none = await search(accessToken, args);
      expect(reference.raw).toBe(none.raw);
      expect(unreadable.raw).toBe(reference.raw);
      expect(missing.raw).toBe(reference.raw);
    });
  });

  it("caps matches per document and pages through documents", async () => {
    const { user, accessToken } = await buildOAuthUser();
    const collection = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
    });
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const doc = await buildDocument({
        teamId: user.teamId,
        userId: user.id,
        collectionId: collection.id,
        text: ["pagedword a", "", "pagedword b", "", "pagedword c"].join("\n"),
      });
      ids.push(doc.id);
    }

    const first = await search(accessToken, {
      query: "pagedword",
      collectionId: collection.id,
      limit: 2,
      maxMatchesPerDocument: 2,
      contextLines: 0,
    });
    expect(first.results).toHaveLength(2);
    expect(first.nextOffset).toBe(2);
    expect(first.results[0].truncated).toBe(true);
    expect(first.results[0].matches).toHaveLength(2);
    expect(first.results[0].matches[0].before).toEqual([]);

    const all = await searchAll(accessToken, {
      query: "pagedword",
      collectionId: collection.id,
      limit: 2,
    });
    expect(all.calls).toBe(3);
    expect(all.pages.map((p) => p.document.id).sort()).toEqual(ids.sort());
  });

  it("rejects a query shorter than two characters", async () => {
    const { accessToken } = await buildOAuthUser();
    const res = await callMcpTool(server, accessToken, "search_lines", {
      query: "a",
    });
    expect(res?.result?.isError).toBe(true);
  });

  it("answers lookups over stand-in pages in one call, with bounded size", async () => {
    const { user, accessToken } = await buildOAuthUser();
    const other = await buildUser({ teamId: user.teamId });
    const collection = await buildCollection({
      teamId: user.teamId,
      userId: user.id,
    });
    const make = (text: string) =>
      buildDocument({
        teamId: user.teamId,
        userId: user.id,
        collectionId: collection.id,
        text,
      });

    // Single-answer lookups: one page holds the answering line.
    const filler = Array.from({ length: 60 }, (_, i) => `row ${i}`).join(
      "\n\n",
    );
    const answer = await make(
      `${filler}\n\nthe alpha-setting is 42\n\n${filler}`,
    );
    // Text only inside a link URL (3 pages) or a path (7 pages).
    for (let i = 0; i < 3; i++) {
      await make(`[link ${i}](https://example.test/linkonly-${i})`);
    }
    for (let i = 0; i < 7; i++) {
      await make(`Stored under \`/data/.pathonly/dir${i}\``);
    }
    // A long tail of unrelated pages, so the scan must page.
    for (let i = 0; i < 64; i++) {
      await make(`tailword page ${i}`);
    }
    const privateCollection = await buildCollection({
      teamId: user.teamId,
      userId: other.id,
      permission: null,
    });
    await buildDocument({
      teamId: user.teamId,
      userId: other.id,
      collectionId: privateCollection.id,
      text: "alpha-setting linkonly pathonly tailword",
    });

    const single = await search(accessToken, { query: "alpha-setting" });
    expect(single.results.map((r) => r.document.id)).toEqual([answer.id]);
    expect(single.raw.length).toBeLessThan(10000);

    const links = await searchAll(accessToken, { query: "linkonly" });
    expect(links.pages).toHaveLength(3);
    const paths = await searchAll(accessToken, { query: ".pathonly/" });
    expect(paths.pages).toHaveLength(7);
    const tail = await searchAll(accessToken, { query: "tailword", limit: 10 });
    expect(tail.pages).toHaveLength(64);
    expect(tail.calls).toBeGreaterThan(1);
    expect(tail.maxLength).toBeLessThan(10000 * 3);
  });
});
