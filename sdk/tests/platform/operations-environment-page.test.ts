/**
 * `page` on the environment operations: the public page an environment's evals
 * open before their first turn (EFTW-128). Asserts what reaches the wire, and
 * that a deployment which cannot store a page is asked before it is sent one.
 */
import { describe, expect, it, vi } from "vitest";
import {
  createEnvironmentOperation,
  PlatformApiClient,
  updateEnvironmentOperation,
} from "../../src/platform/index.js";

const PROJECT = {
  id: "project-1",
  name: "Acme",
  description: null,
  icon: null,
  organizationId: "org-a",
  visibility: null,
  createdAt: 1,
  updatedAt: 1,
};

const ENVIRONMENT = {
  id: "env-live",
  projectId: PROJECT.id,
  name: "Shop",
  hostId: "host-1",
  revision: 4,
  archived: false,
  createdAt: 1,
  updatedAt: 2,
};

const PAGE = {
  startUrl: "https://shop.example.com/",
  approvedTools: ["webmcp:search"],
};

function makeClient(capabilities: Record<string, boolean>) {
  const writes: Array<{ method: string; body: Record<string, unknown> }> = [];
  const fetchMock = vi.fn(async (target: unknown, init?: RequestInit) => {
    const path = new URL(String(target)).pathname;
    if (path === "/api/v1/projects") return Response.json({ items: [PROJECT] });
    if (path.endsWith("/environments/capabilities")) {
      return Response.json(capabilities);
    }
    if (init?.method === "POST" || init?.method === "PATCH") {
      writes.push({
        method: init.method,
        body: JSON.parse(String(init.body)) as Record<string, unknown>,
      });
      return Response.json({ ...ENVIRONMENT, page: PAGE });
    }
    if (path.endsWith("/environments")) {
      return Response.json({ items: [ENVIRONMENT] });
    }
    return Response.json(ENVIRONMENT);
  });
  const client = new PlatformApiClient({
    baseUrl: "https://api.example.com/api/v1",
    getAuth: () => "sk_test",
    fetch: fetchMock as unknown as typeof fetch,
  });
  return { client, writes };
}

describe("environment page", () => {
  it("forwards a page on create once the deployment says it can store one", async () => {
    const { client, writes } = makeClient({ environmentPage: true });

    const created = await createEnvironmentOperation.execute(
      { name: "Shop", hostId: "host-1", page: PAGE },
      { client }
    );

    expect(writes).toEqual([
      { method: "POST", body: { name: "Shop", hostId: "host-1", page: PAGE } },
    ]);
    expect(created.page).toEqual(PAGE);
  });

  it("refuses before writing when the deployment cannot store a page", async () => {
    const { client, writes } = makeClient({});

    await expect(
      createEnvironmentOperation.execute(
        { name: "Shop", hostId: "host-1", page: PAGE },
        { client }
      )
    ).rejects.toThrow(/can't store a page on an environment yet/);
    expect(writes).toEqual([]);
  });

  it("update: a page replaces, null clears without a probe, and either is enough", async () => {
    const { client, writes } = makeClient({ environmentPage: true });

    await updateEnvironmentOperation.execute(
      { environment: "env-live", expectedRevision: 4, page: PAGE },
      { client }
    );
    await updateEnvironmentOperation.execute(
      { environment: "env-live", expectedRevision: 5, page: null },
      { client }
    );

    expect(writes.map((write) => write.body.page)).toEqual([PAGE, null]);
  });

  it("refuses an approved tool not written webmcp:<name>", () => {
    const result = createEnvironmentOperation.inputSchema.safeParse({
      name: "Shop",
      hostId: "host-1",
      page: { startUrl: PAGE.startUrl, approvedTools: ["search"] },
    });

    expect(result.success).toBe(false);
  });
});
