// @vitest-isolate true
import { createHash } from "node:crypto";
import { TextEditMode } from "@shared/types";
import { type Collection, Document, Event } from "@server/models";
import { sequelize } from "@server/storage/database";
import { buildCollection, buildDocument } from "@server/test/factories";
import { buildOAuthUser, callMcpTool } from "@server/test/McpHelper";
import { getTestServer } from "@server/test/support";
import type * as PolicyConfig from "@server/wikiLint/adapters/policyConfig";
import type { PolicySet } from "@server/wikiLint/core/policySet";
import { buildPolicySet } from "@server/wikiLint/core/policySet";
import { DOCUMENT_CONFLICT } from "@server/wikiLint/core/registry";

const state = vi.hoisted(() => ({
  policySet: undefined as PolicySet | undefined,
}));

vi.mock("@server/wikiLint/adapters/policyConfig", async (importOriginal) => {
  const actual = await importOriginal<typeof PolicyConfig>();
  return {
    ...actual,
    getPolicySet: () => state.policySet ?? actual.getPolicySet(),
  };
});

const server = getTestServer();

afterEach(() => {
  state.policySet = undefined;
  vi.restoreAllMocks();
});

const VALID = "## Overview\n\nAll good.";

/** The write paths: no policy (baseline) and an enforced collection. */
const PATHS = ["baseline", "enforced"] as const;

/** One edit and the markdown the document holds afterwards. */
const EDITS = [
  {
    name: "replace",
    args: { text: "## Overview\n\nReplaced" },
    expected: "## Overview\n\nReplaced",
  },
  {
    name: "append",
    args: { text: "\n\nAppended", editMode: TextEditMode.Append },
    expected: "## Overview\n\nAll good.\n\nAppended",
  },
  {
    name: "prepend",
    args: { text: "Prepended\n\n", editMode: TextEditMode.Prepend },
    expected: "Prepended\n\n## Overview\n\nAll good.",
  },
  {
    name: "patch",
    args: {
      text: "Patched.",
      editMode: TextEditMode.Patch,
      findText: "All good.",
    },
    expected: "## Overview\n\nPatched.",
  },
];

/**
 * Builds an actor, a collection under the path's policy and a document.
 *
 * @param path - the write path.
 * @returns the fixture.
 */
async function setup(path: (typeof PATHS)[number]) {
  const actor = await buildOAuthUser();
  const { user } = actor;
  const collection = await buildCollection({
    teamId: user.teamId,
    userId: user.id,
  });
  const document = await buildDocument({
    teamId: user.teamId,
    userId: user.id,
    collectionId: collection.id,
    text: VALID,
  });
  if (path === "enforced") {
    configure(collection);
  }
  return { actor, user, collection, document };
}

/**
 * Serves an enforced policy for the collection.
 *
 * @param collection - the collection.
 */
function configure(collection: Collection) {
  const result = buildPolicySet(
    Buffer.from(
      JSON.stringify({
        schemaVersion: 1,
        collections: {
          [collection.id]: {
            activation: "enforced",
            rules: [
              {
                kind: "required_sections",
                headingLevel: 2,
                headings: ["Overview"],
              },
            ],
          },
        },
      }),
      "utf8"
    ),
    (bytes) => createHash("sha256").update(bytes).digest("hex")
  );
  if (!result.ok) {
    throw new Error("The test configuration must load");
  }
  state.policySet = result.policySet;
}

/**
 * Reads what a write could change.
 *
 * @param team - the team ID.
 * @param id - the document ID.
 * @returns the revision, markdown and the team's event count.
 */
async function snapshot(team: string, id: string) {
  const document = await Document.unscoped().findByPk(id);
  return {
    revision: document!.revisionCount,
    text: document!.text,
    updatedAt: document!.updatedAt,
    events: await Event.count({ where: { teamId: team } }),
  };
}

describe.each(PATHS)(
  "update_document expectedRevision on the %s path",
  (path) => {
    it.each(EDITS)(
      "applies a $name whose expectedRevision matches",
      async ({ args, expected }) => {
        const { actor, user, document } = await setup(path);
        const before = await snapshot(user.teamId, document.id);

        const response = await callMcpTool(
          server,
          actor.accessToken,
          "update_document",
          { id: document.id, expectedRevision: before.revision, ...args }
        );

        expect(response?.result?.isError).toBeUndefined();
        const after = await snapshot(user.teamId, document.id);
        expect(after.text).toBe(expected);
        expect(after.revision).toBe(before.revision + 1);
        const body = JSON.parse(response?.result?.content?.[0]?.text ?? "{}");
        expect(body.revision ?? body.document?.revision).toBe(after.revision);
      }
    );

    it.each(EDITS)(
      "rejects a $name whose expectedRevision is stale and persists nothing",
      async ({ args }) => {
        const { actor, user, document } = await setup(path);
        const before = await snapshot(user.teamId, document.id);

        const response = await callMcpTool(
          server,
          actor.accessToken,
          "update_document",
          { id: document.id, expectedRevision: before.revision + 5, ...args }
        );

        expect(response?.result?.isError).toBe(true);
        expect(response?.result?.content).toEqual([
          {
            type: "text",
            text: JSON.stringify({
              error: {
                id: DOCUMENT_CONFLICT,
                currentRevision: before.revision,
              },
            }),
          },
        ]);
        expect(await snapshot(user.teamId, document.id)).toEqual(before);
      }
    );

    it("rejects a stale unpublish and persists nothing", async () => {
      const { actor, user, document } = await setup(path);
      const before = await snapshot(user.teamId, document.id);

      const response = await callMcpTool(
        server,
        actor.accessToken,
        "update_document",
        {
          id: document.id,
          publish: false,
          expectedRevision: before.revision + 1,
        }
      );

      expect(response?.result?.isError).toBe(true);
      expect(await snapshot(user.teamId, document.id)).toEqual(before);
      expect(
        (await Document.findByPk(document.id))!.publishedAt
      ).not.toBeNull();
    });

    it("compares under the lock, after a write that lands before it", async () => {
      const { actor, user, document } = await setup(path);
      const before = await snapshot(user.teamId, document.id);
      const query = sequelize.query.bind(sequelize);
      let raced = false;
      vi.spyOn(sequelize, "query").mockImplementation((async (
        ...args: Parameters<typeof query>
      ) => {
        const [sql] = args;
        if (
          !raced &&
          typeof sql === "string" &&
          /FROM "?documents"?/.test(sql) &&
          /FOR NO KEY UPDATE/.test(sql)
        ) {
          raced = true;
          await query(
            `UPDATE documents SET "revisionCount" = "revisionCount" + 1 WHERE id = '${document.id}'`
          );
        }
        return query(...args);
      }) as typeof sequelize.query);

      const response = await callMcpTool(
        server,
        actor.accessToken,
        "update_document",
        {
          id: document.id,
          text: "## Overview\n\nLost",
          expectedRevision: before.revision,
        }
      );

      expect(raced).toBe(true);
      expect(response?.result?.isError).toBe(true);
      expect(JSON.parse(response?.result?.content?.[0]?.text ?? "{}")).toEqual({
        error: { id: DOCUMENT_CONFLICT, currentRevision: before.revision + 1 },
      });
      expect((await snapshot(user.teamId, document.id)).text).toBe(before.text);
    });

    it("writes unconditionally when expectedRevision is absent", async () => {
      const { actor, user, document } = await setup(path);
      await Document.unscoped().update(
        { revisionCount: 7 },
        { where: { id: document.id } }
      );

      const response = await callMcpTool(
        server,
        actor.accessToken,
        "update_document",
        { id: document.id, text: "## Overview\n\nReplaced" }
      );

      expect(response?.result?.isError).toBeUndefined();
      const after = await snapshot(user.teamId, document.id);
      expect(after.text).toBe("## Overview\n\nReplaced");
      expect(after.revision).toBe(8);
    });

    it("returns the revision of a created document", async () => {
      const { actor, collection } = await setup(path);

      const response = await callMcpTool(
        server,
        actor.accessToken,
        "create_document",
        { title: "Created", text: VALID, collectionId: collection.id }
      );

      expect(response?.result?.isError).toBeUndefined();
      const body = JSON.parse(response?.result?.content?.[0]?.text ?? "{}");
      const created = await Document.unscoped().findByPk(body.id);
      expect(body.revision).toBe(created!.revisionCount);
    });
  }
);

it("reports no revision for an HTML create, which is loaded after its commit", async () => {
  const { actor, collection } = await setup("baseline");

  const response = await callMcpTool(
    server,
    actor.accessToken,
    "create_document",
    {
      title: "Imported",
      text: "<p>Imported</p>",
      format: "html",
      collectionId: collection.id,
    }
  );

  expect(response?.result?.isError).toBeUndefined();
  const body = JSON.parse(response?.result?.content?.[0]?.text ?? "{}");
  expect(body.success).toBe(true);
  expect(body).not.toHaveProperty("revision");
});
