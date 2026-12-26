import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { dump as dumpYaml } from "js-yaml";
import { db, initializeDB } from "@/lib/db";
import {
  contentRevisionFiles,
  contentRevisions,
  playbookActionAudits,
  playbookContentObjects,
  playbookContentRevisions,
  playbookDrafts,
  playbookPublishBatches,
  playbookPublishBatchItems,
  playbookSnapshots,
} from "@/lib/schema";
import { handlePlaybookAuthoringRequest } from "@/server/admin-api/playbook-authoring";
import { handleAdminApiRequest } from "@/server/admin-api/router";
import { PlaybookActionService, type PlaybookActor } from "@/server/services/playbook-actions";
import {
  bytesAt,
  createPlaybookActionsHarness,
  policyPath,
  policyScript,
  topicPath,
} from "../../../tests/lib/playbook-actions-harness";

const ADMIN_EMAIL = "playbook-authoring-admin@test.local";
const MEMBER_EMAIL = "playbook-authoring-member@test.local";

let root: string;
const environment = { ...process.env };

function adminRequest(pathname: string, email?: string) {
  const headers = new Headers();
  if (email) headers.set("Remote-Email", email);
  return new Request(`http://localhost/api/admin${pathname}`, { headers });
}

interface ApiBody {
  objects?: Array<{
    key?: string;
    slug?: string;
    status?: string;
    error?: { conflicts?: Array<{ id?: string; target?: string; field?: string | null }> };
  }>;
  error?: {
    code?: string;
    conflicts?: Array<{ id?: string; target?: string; field?: string | null }>;
  };
  key?: string;
  slug?: string;
  baseHash?: string | null;
  baseCommit?: string | null;
  commit?: string | null;
  documentText?: string | null;
  draftDocumentText?: string | null;
  relativePath?: string;
  text?: string | null;
  public?: { title?: string } | null;
  full?: { title?: string } | null;
  draft?: {
    operation?: string;
    markdown?: string;
    visibility?: string;
    targetSlug?: string | null;
  } | null;
  publicError?: string | null;
  visibility?: string;
  status?: string;
  batchId?: string;
  batches?: Array<{ batch: { id: string }; items: unknown[] }>;
}

async function readBody(response: Response): Promise<ApiBody> {
  return (await response.json()) as ApiBody;
}

function authoringRequest(
  service: PlaybookActionService,
  actor: PlaybookActor,
  method: string,
  pathname: string,
  body?: Record<string, unknown>
) {
  return handlePlaybookAuthoringRequest(
    new Request(`http://localhost/api/admin${pathname}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    }),
    pathname.split("?")[0] ?? pathname,
    actor,
    { service }
  );
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "playbook-authoring-api-"));
  process.env.DB_PATH = join(root, "db.sqlite");
  process.env.ADMIN_EMAIL = ADMIN_EMAIL;
  delete process.env.STYLE_PLAYBOOK_GITHUB_TOKEN;
  delete process.env.STYLE_PLAYBOOK_GITHUB_WRITE_TOKEN;
  const sqlite = new Database(process.env.DB_PATH);
  migrate(drizzle(sqlite), { migrationsFolder: "drizzle" });
  sqlite.close();
  await initializeDB(true);
});

beforeEach(async () => {
  await db.delete(contentRevisionFiles);
  await db.delete(contentRevisions);
  await db.delete(playbookContentObjects);
  await db.delete(playbookContentRevisions);
  await db.delete(playbookSnapshots);
  await db.delete(playbookActionAudits);
  await db.delete(playbookPublishBatchItems);
  await db.delete(playbookPublishBatches);
  await db.delete(playbookDrafts);
});

afterEach(() => {
  delete process.env.STYLE_PLAYBOOK_GITHUB_TOKEN;
  delete process.env.STYLE_PLAYBOOK_GITHUB_WRITE_TOKEN;
});

afterAll(() => {
  for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
  Object.assign(process.env, environment);
  rmSync(root, { recursive: true, force: true });
});

describe("admin Playbook authoring API", () => {
  test("keeps authoring endpoints admin-only", async () => {
    const anonymous = await handleAdminApiRequest(
      adminRequest("/playbook/objects"),
      "/playbook/objects"
    );
    expect(anonymous.status).toBe(401);

    const member = await handleAdminApiRequest(
      adminRequest("/playbook/objects", MEMBER_EMAIL),
      "/playbook/objects"
    );
    expect(member.status).toBe(403);

    const admin = await handleAdminApiRequest(
      adminRequest("/playbook/objects", ADMIN_EMAIL),
      "/playbook/objects"
    );
    expect(admin.status).toBe(503);
    expect(await readBody(admin)).toMatchObject({
      error: { code: "unavailable" },
    });

    for (const { pathname, method, status } of [
      { pathname: "/playbook/pull", method: "POST", status: 503 },
      { pathname: "/playbook/rollback", method: "POST", status: 503 },
      { pathname: "/playbook/diff", method: "GET", status: 503 },
      { pathname: "/playbook/mirror/retry", method: "POST", status: 503 },
    ]) {
      const headers = new Headers({ "Remote-Email": ADMIN_EMAIL });
      const response = await handleAdminApiRequest(
        new Request(`http://localhost/api/admin${pathname}`, {
          method,
          headers,
          ...(method === "POST" ? { body: "{}" } : {}),
        }),
        pathname
      );
      expect(response.status).not.toBe(404);
      expect(response.status).toBe(status);
    }
  });

  test("creates, reads, updates, previews, publishes, and moves object drafts", async () => {
    const { service, source, writer, actor } = createPlaybookActionsHarness();

    const listed = await authoringRequest(service, actor, "GET", "/playbook/objects");
    expect(listed?.status).toBe(200);
    const listPayload = await readBody(listed as Response);
    expect(listPayload.objects?.map((object) => object.key)).toEqual([
      "policy:private-policy",
      "policy:safe-release",
      "project:blog-platform",
      "topic:delivery",
    ]);

    const created = await authoringRequest(service, actor, "POST", "/playbook/objects", {
      kind: "topic",
      slug: "new-topic",
      body: "# New Topic\n\nInitial body.",
      frontmatter: {
        token: "新主题",
        catalog_visibility: "public",
        catalog_categories: ["工程"],
        related_projects: ["blog-platform"],
        routing: [{ group: "general", match: ["new-topic"] }],
      },
    });
    expect(created?.status).toBe(200);
    expect(await readBody(created as Response)).toMatchObject({
      key: "topic:new-topic",
      draft: { operation: "create", status: "draft" },
    });

    const delivery = await authoringRequest(
      service,
      actor,
      "GET",
      "/playbook/objects/topic/delivery"
    );
    expect(delivery?.status).toBe(200);
    const deliveryBody = await readBody(delivery as Response);
    expect(deliveryBody.documentText).toContain("稳定发布");

    const updated = await authoringRequest(
      service,
      actor,
      "PATCH",
      "/playbook/objects/topic/delivery",
      {
        baseHash: deliveryBody.baseHash,
        body: "# Topic: 可靠交付\n\n更新后的正文。\n",
      }
    );
    expect(updated?.status).toBe(200);
    expect(await readBody(updated as Response)).toMatchObject({
      key: "topic:delivery",
      draft: { operation: "update", status: "draft" },
    });
    const revision = db.select().from(contentRevisions).all();
    expect(revision.map((row) => row.changeKind)).toEqual(["create_draft", "update_draft"]);
    expect(revision.map((row) => row.actorKind)).toEqual(["admin", "admin"]);
    expect(revision[1]?.tool).toBe("playbook.update_draft");

    const detailed = await authoringRequest(
      service,
      actor,
      "GET",
      "/playbook/objects/topic/delivery"
    );
    expect((await readBody(detailed as Response)).draftDocumentText).toContain("更新后的正文");

    const preview = await authoringRequest(
      service,
      actor,
      "GET",
      "/playbook/objects/topic/delivery/preview"
    );
    expect(preview?.status).toBe(200);
    const previewBody = await readBody(preview as Response);
    expect(previewBody.full?.title).toBe("可靠交付");
    expect(previewBody.draft?.markdown).toContain("更新后的正文");

    const publish = await authoringRequest(service, actor, "POST", "/playbook/publish", {
      objects: [
        { kind: "topic", slug: "delivery" },
        { kind: "topic", slug: "new-topic" },
      ],
    });
    expect(publish?.status).toBe(200);
    const publishBody = await readBody(publish as Response);
    expect(publishBody.status).toBe("published");
    expect(publishBody.objects?.map((item) => item.key)).toEqual([
      "topic:delivery",
      "topic:new-topic",
    ]);
    expect(publishBody.commit).toBe(writer.commit);
    expect(writer.treeEntries[0]?.map((entry: { path: string }) => entry.path)).toEqual(
      expect.arrayContaining([topicPath])
    );
    expect(bytesAt(writer.files, topicPath)).toContain("更新后的正文");

    const status = await authoringRequest(
      service,
      actor,
      "GET",
      `/playbook/status?batchId=${publishBody.batchId}`
    );
    const statusBody = await readBody(status as Response);
    expect(statusBody.batches?.[0]?.batch.id).toBe(publishBody.batchId);
    expect(statusBody.batches?.[0]?.items).toHaveLength(2);

    source.adopt(writer.files, writer.commit, writer.tree);
    await authoringRequest(service, actor, "GET", "/playbook/status");

    const moved = await authoringRequest(
      service,
      actor,
      "POST",
      "/playbook/objects/topic/new-topic/move",
      {
        toSlug: "renamed-topic",
        baseHash: (
          await readBody(
            (await authoringRequest(
              service,
              actor,
              "GET",
              "/playbook/objects/topic/new-topic"
            )) as Response
          )
        ).baseHash,
      }
    );
    expect(moved?.status).toBe(200);
    expect(await readBody(moved as Response)).toMatchObject({
      key: "topic:new-topic",
      slug: "renamed-topic",
      draft: { operation: "move", targetSlug: "renamed-topic" },
    });

    const movedPublish = await authoringRequest(service, actor, "POST", "/playbook/publish", {
      objects: [{ kind: "topic", slug: "renamed-topic" }],
    });
    expect((await readBody(movedPublish as Response)).status).toBe("published");
    source.adopt(writer.files, writer.commit, writer.tree);
    const afterMove = await readBody(
      (await authoringRequest(service, actor, "GET", "/playbook/objects")) as Response
    );
    expect(afterMove.objects?.map((object) => object.slug)).toEqual(
      expect.arrayContaining(["renamed-topic"])
    );
    expect(afterMove.objects?.map((object) => object.slug)).not.toContain("new-topic");
  });

  test("handles resources, deletions, validation, and stale bases", async () => {
    const { service, source, writer, actor } = createPlaybookActionsHarness();

    const policy = await readBody(
      (await authoringRequest(
        service,
        actor,
        "GET",
        "/playbook/objects/policy/safe-release"
      )) as Response
    );

    const written = await authoringRequest(
      service,
      actor,
      "PUT",
      "/playbook/objects/policy/safe-release/resources",
      {
        path: "assets/notes.md",
        text: "# Notes\n",
        baseHash: policy.baseHash,
      }
    );
    expect(written?.status).toBe(200);
    expect(await readBody(written as Response)).toMatchObject({
      relativePath: "assets/notes.md",
      text: "# Notes\n",
    });

    const read = await authoringRequest(
      service,
      actor,
      "GET",
      "/playbook/objects/policy/safe-release/resources?path=assets/notes.md"
    );
    expect((await readBody(read as Response)).text).toBe("# Notes\n");

    const removed = await authoringRequest(
      service,
      actor,
      "DELETE",
      "/playbook/objects/policy/safe-release/resources",
      { path: "assets/notes.md" }
    );
    expect(removed?.status).toBe(200);

    const published = await authoringRequest(service, actor, "POST", "/playbook/publish", {
      objects: [{ kind: "policy", slug: "safe-release" }],
    });
    expect((await readBody(published as Response)).status).toBe("published");
    expect(bytesAt(writer.files, policyPath)).toContain("Release instructions");
    expect(writer.files.has(policyScript)).toBe(true);
    source.adopt(writer.files, writer.commit, writer.tree);

    const deleted = await authoringRequest(
      service,
      actor,
      "DELETE",
      "/playbook/objects/policy/private-policy",
      {
        baseHash: (
          await readBody(
            (await authoringRequest(
              service,
              actor,
              "GET",
              "/playbook/objects/policy/private-policy"
            )) as Response
          )
        ).baseHash,
      }
    );
    expect(deleted?.status).toBe(200);
    expect(await readBody(deleted as Response)).toMatchObject({
      key: "policy:private-policy",
      draft: { operation: "delete" },
    });
    const deletePublish = await authoringRequest(service, actor, "POST", "/playbook/publish", {
      objects: [{ kind: "policy", slug: "private-policy" }],
    });
    expect((await readBody(deletePublish as Response)).status).toBe("published");
    expect(
      writer.treeEntries
        .at(-1)
        ?.some((entry: { path: string }) => entry.path.includes("private-policy"))
    ).toBe(true);

    const missing = await authoringRequest(
      service,
      actor,
      "GET",
      "/playbook/objects/topic/missing"
    );
    expect(missing?.status).toBe(404);

    const duplicate = await authoringRequest(service, actor, "POST", "/playbook/objects", {
      kind: "topic",
      slug: "delivery",
      body: "# Duplicate",
      frontmatter: {
        token: "重复",
        catalog_visibility: "public",
        catalog_categories: ["工程"],
        related_projects: [],
        routing: [{ group: "general", match: ["delivery"] }],
      },
    });
    expect(duplicate?.status).toBe(400);

    const stale = await authoringRequest(
      service,
      actor,
      "PATCH",
      "/playbook/objects/topic/delivery",
      {
        baseHash: "f".repeat(64),
        body: "# Stale",
      }
    );
    expect(stale?.status).toBe(409);

    const emptyPublish = await authoringRequest(service, actor, "POST", "/playbook/publish", {
      objects: [],
    });
    expect((await readBody(emptyPublish as Response)).status).toBe("invalid");
  });

  test("rejects malformed JSON bodies instead of treating them as empty updates", async () => {
    const { service, actor } = createPlaybookActionsHarness();
    const malformed = (method: string, pathname: string) =>
      handlePlaybookAuthoringRequest(
        new Request(`http://localhost/api/admin${pathname}`, {
          method,
          headers: { "content-type": "application/json" },
          body: "{not json",
        }),
        pathname,
        actor,
        { service }
      );

    const patch = await malformed("PATCH", "/playbook/objects/topic/delivery");
    expect(patch?.status).toBe(400);

    const publish = await malformed("POST", "/playbook/publish");
    expect(publish?.status).toBe(400);
  });

  test("keeps public and private previews on their own projections", async () => {
    const { service, actor } = createPlaybookActionsHarness();

    const publicPreview = await readBody(
      (await authoringRequest(
        service,
        actor,
        "GET",
        "/playbook/objects/policy/safe-release/preview"
      )) as Response
    );
    expect(publicPreview.public?.title).toBe("Safe Release");
    expect(publicPreview.full?.title).toBe("Safe Release");
    expect(publicPreview.publicError).toBeNull();

    const privatePreview = await readBody(
      (await authoringRequest(
        service,
        actor,
        "GET",
        "/playbook/objects/policy/private-policy/preview"
      )) as Response
    );
    expect(privatePreview.visibility).toBe("private");
    expect(privatePreview.public).toBeNull();
    expect(privatePreview.full?.title).toBe("Private Policy");

    const updated = await authoringRequest(
      service,
      actor,
      "PATCH",
      "/playbook/objects/policy/private-policy",
      { body: "# Private Policy\n\nDraft instructions." }
    );
    expect(updated?.status).toBe(200);
    const draftPreview = await readBody(
      (await authoringRequest(
        service,
        actor,
        "GET",
        "/playbook/objects/policy/private-policy/preview"
      )) as Response
    );
    expect(draftPreview.draft?.markdown).toContain("Draft instructions");
    expect(draftPreview.draft?.visibility).toBe("private");
  });

  test("returns merge conflicts and accepts explicit resolutions on republish", async () => {
    const { service, source, writer, actor } = createPlaybookActionsHarness();
    const current = await readBody(
      (await authoringRequest(
        service,
        actor,
        "GET",
        "/playbook/objects/topic/delivery"
      )) as Response
    );
    await authoringRequest(service, actor, "PATCH", "/playbook/objects/topic/delivery", {
      baseHash: current.baseHash,
      body: "# Topic: 可靠交付\n\n稳定发布。\n\n## Definition\n\n本地定义。",
    });
    const remote = new Map(writer.files);
    remote.set(
      topicPath,
      new TextEncoder().encode(
        `---\n${dumpYaml({
          slug: "delivery",
          token: "可靠交付",
          catalog_visibility: "public",
          catalog_categories: ["工程"],
          related_projects: ["blog-platform"],
          routing: [{ group: "engineering", match: ["delivery"] }],
        })}---\n\n# Topic: 可靠交付\n\n稳定发布。\n\n## Definition\n\n远端定义。"\n`
      )
    );
    source.adopt(remote, "b".repeat(40), "2".repeat(40));

    const published = await readBody(
      (await authoringRequest(service, actor, "POST", "/playbook/publish", {
        objects: [{ kind: "topic", slug: "delivery" }],
      })) as Response
    );
    expect(published.status).toBe("conflict");
    const conflict = published.objects?.[0]?.error?.conflicts?.[0];
    expect(conflict?.target).toBe("body");
    expect(conflict?.id).toBeString();

    const republished = await readBody(
      (await authoringRequest(service, actor, "POST", "/playbook/publish", {
        objects: [
          {
            kind: "topic",
            slug: "delivery",
            resolutions: [{ conflictId: conflict?.id, choice: "local" }],
          },
        ],
      })) as Response
    );
    expect(republished.status).toBe("published");
    expect(bytesAt(writer.files, topicPath)).toContain("本地定义。");
  });

  test("streams progress before the Playbook result", async () => {
    const { service, actor } = createPlaybookActionsHarness();
    const current = await readBody(
      (await authoringRequest(
        service,
        actor,
        "GET",
        "/playbook/objects/topic/delivery"
      )) as Response
    );
    await authoringRequest(service, actor, "PATCH", "/playbook/objects/topic/delivery", {
      baseHash: current.baseHash,
      body: "# Topic: 可靠交付\n\n流式发布。\n",
    });
    const response = await handlePlaybookAuthoringRequest(
      new Request("http://localhost/api/admin/playbook/publish", {
        method: "POST",
        headers: { accept: "text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ objects: [{ kind: "topic", slug: "delivery" }] }),
      }),
      "/playbook/publish",
      actor,
      { service }
    );

    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toContain("text/event-stream");
    expect(response?.headers.get("cache-control")).toContain("no-transform");
    expect(response?.headers.get("x-accel-buffering")).toBe("no");

    const body = await response?.text();
    const progressOffset = body?.indexOf("event: progress") ?? -1;
    const resultOffset = body?.indexOf("event: result") ?? -1;
    expect(progressOffset).toBe(0);
    expect(resultOffset).toBeGreaterThan(progressOffset);
    expect(body).toContain('"phase":"validate"');
    expect(body).toContain('"phase":"project"');
    expect(body).toContain('"phase":"switch"');
    expect(body).toContain('"status":"published"');
  });

  test("streams structured errors instead of gateway failures", async () => {
    const service = new PlaybookActionService({
      config: { repository: "IvanLi-CN/style-playbook-skills", ref: "main", token: "read-token" },
      sourceTransport: null,
      writeTransport: null,
    });
    const response = await handlePlaybookAuthoringRequest(
      new Request("http://localhost/api/admin/playbook/objects", {
        headers: { accept: "text/event-stream" },
      }),
      "/playbook/objects",
      { id: "admin-1", source: "admin" },
      { service }
    );

    expect(response?.status).toBe(200);
    const body = await response?.text();
    expect(body).toContain("event: error");
    expect(body).toContain('"code":"unavailable"');
  });

  test("streams a publish result after parsing the request body", async () => {
    const { service, actor } = createPlaybookActionsHarness();
    const response = await handlePlaybookAuthoringRequest(
      new Request("http://localhost/api/admin/playbook/publish", {
        method: "POST",
        headers: { accept: "text/event-stream", "content-type": "application/json" },
        body: JSON.stringify({ objects: [{ kind: "topic", slug: "delivery" }] }),
      }),
      "/playbook/publish",
      actor,
      { service }
    );

    expect(response?.status).toBe(200);
    const body = await response?.text();
    expect(body).toContain("event: result");
    expect(body).toContain('"status":"invalid"');
  });

  test("rejects malformed mirror retry request bodies", async () => {
    const { service, actor } = createPlaybookActionsHarness();
    for (const body of ["{", "[]", "null", '"x"']) {
      const response = await handlePlaybookAuthoringRequest(
        new Request("http://localhost/api/admin/playbook/mirror/retry", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body,
        }),
        "/playbook/mirror/retry",
        actor,
        { service }
      );
      expect(response?.status).toBe(400);
      expect(await response?.json()).toMatchObject({ error: { code: "validation" } });
    }
  });

  test("rejects invalid mirror retry scopes instead of retrying all batches", async () => {
    const { service, actor } = createPlaybookActionsHarness();
    for (const body of [
      { batchId: "" },
      { batchId: 123 },
      { limit: 0 },
      { limit: 21 },
      { limit: 1.5 },
    ]) {
      const response = await authoringRequest(
        service,
        actor,
        "POST",
        "/playbook/mirror/retry",
        body
      );
      expect(response?.status).toBe(400);
      expect(await response?.json()).toMatchObject({ error: { code: "validation" } });
    }
  });

  test("serves read-only Playbook diff and rejects unsupported methods", async () => {
    const { service, actor } = createPlaybookActionsHarness();
    const response = await authoringRequest(service, actor, "GET", "/playbook/diff");
    expect(response?.status).toBe(200);
    const body = (await response?.json()) as { status?: string; items?: unknown[] };
    expect(body.status).toBe("ready");
    expect(body.items?.length).toBeGreaterThan(0);

    const post = await authoringRequest(service, actor, "POST", "/playbook/diff", {});
    expect(post?.status).toBe(405);
  });

  test("returns unconfigured status for diff without source credentials", async () => {
    const service = new PlaybookActionService({
      config: { repository: "IvanLi-CN/style-playbook-skills", ref: "main", token: "read-token" },
      sourceTransport: null,
      writeTransport: null,
    });
    const response = await authoringRequest(
      service,
      { id: "admin-1", source: "admin" },
      "GET",
      "/playbook/diff"
    );
    expect(response?.status).toBe(503);
    expect(await response?.json()).toMatchObject({ error: { code: "unconfigured" } });
  });

  test("streams progress before the Playbook diff result", async () => {
    const { service, actor } = createPlaybookActionsHarness();
    const response = await handlePlaybookAuthoringRequest(
      new Request("http://localhost/api/admin/playbook/diff", {
        headers: { accept: "text/event-stream" },
      }),
      "/playbook/diff",
      actor,
      { service }
    );
    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toContain("text/event-stream");
    const body = await response?.text();
    expect(body).toContain("event: progress");
    expect(body).toContain("event: result");
    expect(body.indexOf("event: progress")).toBeLessThan(body.indexOf("event: result"));
    expect(body).toContain('"status":"ready"');
  });

  test("retries a failed mirror batch through the HTTP route", async () => {
    const { service, writer, actor } = createPlaybookActionsHarness();
    const current = await readBody(
      (await authoringRequest(
        service,
        actor,
        "GET",
        "/playbook/objects/topic/delivery"
      )) as Response
    );
    await authoringRequest(service, actor, "PATCH", "/playbook/objects/topic/delivery", {
      baseHash: current.baseHash,
      body: "# Topic: 可靠交付\n\n镜像重试正文。\n",
    });
    writer.failCreateCommit = new Error("GitHub is unavailable");
    const published = await readBody(
      (await authoringRequest(service, actor, "POST", "/playbook/publish", {
        objects: [{ kind: "topic", slug: "delivery" }],
      })) as Response
    );
    expect(published.status).toBe("published");
    writer.failCreateCommit = null;

    const retried = await authoringRequest(service, actor, "POST", "/playbook/mirror/retry", {
      batchId: published.batchId,
    });
    expect(retried?.status).toBe(200);
    expect(await retried?.json()).toMatchObject({ status: "mirrored", mirrored: 1 });
  });
});
