import env from "@server/env";
import {
  buildCollection,
  buildDocument,
  buildUser,
} from "@server/test/factories";
import { getTestServer } from "@server/test/support";
import { buildOAuthUser, callMcpTool } from "@server/test/McpHelper";

const server = getTestServer();

type Payload = { results: { document: { id: string } }[]; nextOffset?: number };

async function lines(accessToken: string, args: Record<string, unknown>) {
  const res = await callMcpTool(server, accessToken, "search_lines", args);
  const raw: string = res?.result?.content?.[0]?.text ?? "";
  if (res?.result?.isError) {
    throw new Error(raw);
  }
  return { ...(JSON.parse(raw) as Payload), raw };
}

async function linesAll(accessToken: string, args: Record<string, unknown>) {
  const ids: string[] = [];
  let offset: number | undefined = 0;
  while (offset !== undefined) {
    const page: Payload = await lines(accessToken, { ...args, offset });
    ids.push(...page.results.map((r) => r.document.id));
    offset = page.nextOffset;
  }
  return ids.sort();
}

async function listIds(accessToken: string, args: Record<string, unknown>) {
  const res = await callMcpTool(server, accessToken, "list_documents", args);
  const items = (res?.result?.content ?? []).flatMap((c: { text: string }) => {
    try {
      return [JSON.parse(c.text) as { document?: { id: string } }];
    } catch {
      return [];
    }
  });
  return items.flatMap((i: { document?: { id: string } }) =>
    i.document ? [i.document.id] : []
  ) as string[];
}

const original = env.MCP_SEARCH_HIDDEN_DOCUMENT_IDS;
afterEach(() => {
  env.MCP_SEARCH_HIDDEN_DOCUMENT_IDS = original;
});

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
  const word = "hidword";
  const above = await buildDocument({ ...base, text: `${word} above` });
  const root = await buildDocument({
    ...base,
    parentDocumentId: above.id,
    text: `${word} root`,
  });
  const child = await buildDocument({
    ...base,
    parentDocumentId: root.id,
    text: `${word} child`,
  });
  const archived = await buildDocument({
    ...base,
    parentDocumentId: root.id,
    text: `${word} archived`,
    archivedAt: new Date(),
  });
  const visible: string[] = [above.id];
  for (let i = 0; i < 3; i++) {
    visible.push((await buildDocument({ ...base, text: `${word} v` })).id);
  }
  env.MCP_SEARCH_HIDDEN_DOCUMENT_IDS = [root.id];
  return {
    user,
    accessToken,
    collection,
    base,
    above,
    root,
    child,
    archived,
    visible: visible.sort(),
    args: { query: word, collectionId: collection.id },
  };
}

describe("pages hidden from MCP search", () => {
  it("hides the root and subtree in search_lines, includeHidden restores", async () => {
    const { accessToken, args, visible, root, child, archived } = await tree();
    expect(await linesAll(accessToken, args)).toEqual(visible);
    expect(
      await linesAll(accessToken, {
        ...args,
        includeArchived: true,
      })
    ).toEqual(visible);
    expect(
      await linesAll(accessToken, {
        ...args,
        includeHidden: true,
        includeArchived: true,
      })
    ).toEqual([...visible, root.id, child.id, archived.id].sort());
  });

  it("hides pages added under a root later", async () => {
    const { accessToken, args, visible, base, root } = await tree();
    await buildDocument({
      ...base,
      parentDocumentId: root.id,
      text: "hidword later",
    });
    expect(await linesAll(accessToken, args)).toEqual(visible);
  });

  it("pages each visible page exactly once with limit 1", async () => {
    const { accessToken, args, visible } = await tree();
    expect(await linesAll(accessToken, { ...args, limit: 1 })).toEqual(visible);
  });

  it("works together with excludeDocumentIds", async () => {
    const { accessToken, args, visible, above } = await tree();
    expect(
      await linesAll(accessToken, { ...args, excludeDocumentIds: [above.id] })
    ).toEqual(visible.filter((id) => id !== above.id));
  });

  it("searches a scope inside the hidden set, not one above it", async () => {
    const { accessToken, above, root, child } = await tree();
    const scoped = await linesAll(accessToken, {
      query: "hidword",
      documentId: root.id,
    });
    expect(scoped).toEqual([root.id, child.id].sort());
    expect(
      await linesAll(accessToken, { query: "hidword", documentId: child.id })
    ).toEqual([child.id]);
    expect(
      await linesAll(accessToken, { query: "hidword", documentId: above.id })
    ).toEqual([above.id]);
  });

  it("answers identically without configuration, for includeHidden and for unreadable roots", async () => {
    const { user, accessToken, args, root } = await tree();
    env.MCP_SEARCH_HIDDEN_DOCUMENT_IDS = undefined;
    const plain = await lines(accessToken, { ...args, limit: 2 });
    const plainList = await listIds(accessToken, { query: "hidword" });
    expect(
      (await lines(accessToken, { ...args, limit: 2, includeHidden: true })).raw
    ).toBe(plain.raw);
    expect(plain.results.map((r) => r.document.id)).toContain(root.id);

    // A root the caller cannot read hides nothing.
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
      text: "hidword secret",
    });
    const before = await lines(accessToken, { ...args, limit: 2 });
    env.MCP_SEARCH_HIDDEN_DOCUMENT_IDS = [
      secret.id,
      "6f1c0b1e-2a3d-4c5e-8f90-123456789abc",
    ];
    expect((await lines(accessToken, { ...args, limit: 2 })).raw).toBe(
      before.raw
    );
    expect(await listIds(accessToken, { query: "hidword" })).toEqual(plainList);
  });

  it("hides from list_documents with a query, includeHidden restores", async () => {
    const { accessToken, collection, visible, root, child } = await tree();
    const args = { query: "hidword", collectionId: collection.id };
    expect((await listIds(accessToken, args)).sort()).toEqual(visible);
    expect(
      (await listIds(accessToken, { ...args, includeHidden: true })).sort()
    ).toEqual([...visible, root.id, child.id].sort());
  });

  it("does not return a hidden page for a query that is its id", async () => {
    const { accessToken, root } = await tree();
    expect(await listIds(accessToken, { query: root.id })).not.toContain(
      root.id
    );
    expect(await listIds(accessToken, { query: root.urlId })).not.toContain(
      root.id
    );
    expect(
      await listIds(accessToken, { query: root.id, includeHidden: true })
    ).toContain(root.id);
  });

  it("leaves list_documents without a query unchanged", async () => {
    const { accessToken, root } = await tree();
    expect(await listIds(accessToken, {})).toContain(root.id);
  });
});
