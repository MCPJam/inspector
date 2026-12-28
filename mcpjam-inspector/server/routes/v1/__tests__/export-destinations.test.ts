/**
 * Export destination routes: the six calls over `exportDestinations:*`, the
 * path's organization checked before any write, credentials never echoed,
 * and the backend's refusals mapped to v1 errors.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";
import { Hono } from "hono";

const queryMock = vi.fn();
const actionMock = vi.fn();

vi.mock("convex/browser", () => ({
  ConvexHttpClient: class {
    setAuth() {}
    query(...args: unknown[]) {
      return queryMock(...args);
    }
    action(...args: unknown[]) {
      return actionMock(...args);
    }
  },
}));

vi.mock("../../../utils/v1-convex-token.js", () => ({
  getConvexBearerForRequest: async () => "convex-jwt",
}));

import exportDestinations from "../export-destinations.js";
import { v1OnError } from "../envelope.js";
import { isGuestAllowedV1Request } from "../guest-allowed-paths.js";

const ORG = "org1xxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const BASE = `/api/v1/organizations/${ORG}/export-destinations`;
const ONE = `${BASE}/dest1`;
const SECRET = "test-secret-value-not-to-echo";

const ROW = {
  _id: "dest1",
  id: "dest1",
  organizationId: ORG,
  name: "Lake",
  provider: "s3",
  bucket: "example-bucket",
  region: "us-east-1",
  prefix: "mcp",
  credentialHint: "access key ending 1234",
  enabled: true,
  createdBy: "user1",
  createdAt: 1,
  updatedAt: 2,
};

const DTO = {
  id: "dest1",
  organizationId: ORG,
  name: "Lake",
  provider: "s3",
  bucket: "example-bucket",
  region: "us-east-1",
  endpoint: null,
  accountName: null,
  container: null,
  prefix: "mcp",
  credentialHint: "access key ending 1234",
  enabled: true,
  lastTest: null,
  createdAt: 1,
  updatedAt: 2,
};

const CREATE = {
  name: "Lake",
  provider: "s3",
  bucket: "example-bucket",
  region: "us-east-1",
  prefix: "mcp",
  credentials: { accessKeyId: "AKIAEXAMPLE1234", secretAccessKey: SECRET },
};

function app() {
  const root = new Hono();
  root.onError(v1OnError);
  root.route("/api/v1", exportDestinations);
  return root;
}

function send(method: string, path: string, body?: unknown) {
  return app().request(path, {
    method,
    ...(body === undefined
      ? {}
      : {
          body: typeof body === "string" ? body : JSON.stringify(body),
          headers: { "content-type": "application/json" },
        }),
  });
}

beforeEach(() => {
  vi.stubEnv("CONVEX_URL", "https://convex.test");
  vi.clearAllMocks();
  queryMock.mockImplementation(async (name: unknown) => {
    if (String(name) === "exportDestinations:get") return ROW;
    if (String(name) === "exportDestinations:list") return [ROW];
    throw new Error(`unexpected query ${String(name)}`);
  });
  actionMock.mockImplementation(async (name: unknown) =>
    String(name) === "exportDestinations:remove"
      ? null
      : String(name) === "exportDestinations:test"
        ? { ok: false, message: "AccessDenied" }
        : ROW,
  );
});

describe("export destination routes", () => {
  it("lists the organization's destinations, publishing only named fields", async () => {
    const res = await send("GET", BASE);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [DTO] });
    expect(queryMock).toHaveBeenCalledWith("exportDestinations:list", {
      organizationId: ORG,
    });
  });

  it("creates one, passing the credentials in and never back out", async () => {
    const res = await send("POST", BASE, CREATE);
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual(DTO);
    expect(text).not.toContain(SECRET);
    expect(actionMock).toHaveBeenCalledWith("exportDestinations:create", {
      organizationId: ORG,
      ...CREATE,
    });
  });

  it("reads, updates, deletes and tests by the id the read returned", async () => {
    expect(await (await send("GET", ONE)).json()).toEqual(DTO);

    const updated = await send("PATCH", ONE, { enabled: false });
    expect(updated.status).toBe(200);
    expect(actionMock).toHaveBeenLastCalledWith("exportDestinations:update", {
      destinationId: "dest1",
      enabled: false,
    });

    expect(await (await send("DELETE", ONE)).json()).toEqual({
      id: "dest1",
      deleted: true,
    });
    expect(actionMock).toHaveBeenLastCalledWith("exportDestinations:remove", {
      destinationId: "dest1",
    });

    expect(await (await send("POST", `${ONE}/test`)).json()).toEqual({
      id: "dest1",
      ok: false,
      message: "AccessDenied",
    });
    expect(queryMock).toHaveBeenCalledWith("exportDestinations:get", {
      destinationId: "dest1",
    });
  });

  it.each([
    ["PATCH", ONE, { name: "Other" }],
    ["DELETE", ONE, undefined],
    ["POST", `${ONE}/test`, undefined],
  ])(
    "404s %s for a destination in another organization before writing",
    async (method, path, body) => {
      queryMock.mockResolvedValue({
        ...ROW,
        organizationId: "org2xxxxxxxxxxxxxxxxxxxxxxxxxxxx",
      });
      const res = await send(method, path, body);
      expect(res.status).toBe(404);
      expect(actionMock).not.toHaveBeenCalled();
    },
  );

  it("answers the backend's not-found as 404", async () => {
    queryMock.mockRejectedValue(
      new ConvexError({
        code: "NOT_FOUND",
        message: "Export destination not found.",
      }),
    );
    expect((await send("GET", ONE)).status).toBe(404);
  });

  it.each([
    ["no credentials", { ...CREATE, credentials: undefined }],
    [
      "an unknown credential field",
      { ...CREATE, credentials: { ...CREATE.credentials, token: "x" } },
    ],
    ["an unknown provider", { ...CREATE, provider: "ftp" }],
    ["an unknown field", { ...CREATE, region2: "x" }],
    ["malformed JSON", "{not json"],
  ])(
    "400s a create with %s before asking the backend",
    async (_label, body) => {
      const res = await send("POST", BASE, body);
      expect(res.status).toBe(400);
      expect(actionMock).not.toHaveBeenCalled();
    },
  );

  it("never echoes a credential in a refusal", async () => {
    const tooLong = `${SECRET}${"x".repeat(5_000)}`;
    const res = await send("POST", BASE, {
      ...CREATE,
      credentials: { accessKeyId: "id", secretAccessKey: tooLong },
    });
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain(SECRET);
  });

  it("400s an update with nothing to change", async () => {
    const res = await send("PATCH", ONE, {});
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message: string }).message).toBe(
      "Provide at least one field to update.",
    );
    expect(actionMock).not.toHaveBeenCalled();
  });

  it("answers 403 with the feature when the organization lacks it", async () => {
    actionMock.mockRejectedValue(
      new ConvexError({
        code: "FEATURE_UNAVAILABLE",
        message: "Export destinations are not available for this organization.",
        feature: "export-destinations",
      }),
    );
    const res = await send("POST", BASE, CREATE);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      code: "FORBIDDEN",
      details: { code: "FEATURE_UNAVAILABLE", feature: "export-destinations" },
    });
  });

  it("answers 400 with the backend's words for its own validation", async () => {
    actionMock.mockRejectedValue(
      new ConvexError({
        code: "VALIDATION",
        message: "Region is required for S3, such as us-east-1.",
      }),
    );
    const res = await send("POST", BASE, { ...CREATE, region: undefined });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { message: string }).message).toBe(
      "Region is required for S3, such as us-east-1.",
    );
  });

  it("404s a malformed organization id without asking the backend", async () => {
    const path = "/api/v1/organizations/not-an-id/export-destinations";
    expect((await send("GET", path)).status).toBe(404);
    expect((await send("POST", path, CREATE)).status).toBe(404);
    expect(queryMock).not.toHaveBeenCalled();
    expect(actionMock).not.toHaveBeenCalled();
  });

  it.each([
    ["GET", BASE],
    ["POST", BASE],
    ["GET", ONE],
    ["PATCH", ONE],
    ["DELETE", ONE],
    ["POST", `${ONE}/test`],
  ])("keeps %s %s guest-closed", (method, path) => {
    expect(isGuestAllowedV1Request(method, path)).toBe(false);
  });
});
