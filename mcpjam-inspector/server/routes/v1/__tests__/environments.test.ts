import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";

// Covers the v1 PROJECT ENVIRONMENT surface (server/routes/v1/environments.ts):
// auth + guest gating, the public DTO mapping (no Convex `environmentId` leak),
// the project-scoped Convex calls (every read/write forwards the path
// `projectId`, so cross-project ids 404 inside Convex), and the two contracts
// the public surface must not smooth over — the required `expectedRevision`
// precondition (stale ⇒ 409) and the omitted-vs-null tri-state on PATCH.
//
// Convex is mocked at the `convex/browser` boundary, so these tests prove the
// gateway's behavior and the ARGS it forwards — NOT that the backend accepts
// them. The backend validators, admin gate, and project scoping live in
// mcpjam-backend/convex/projectEnvironments.ts and are covered there.

const {
  validateGuestTokenMock,
  validateApiKeyMock,
  resolveUserByExternalIdMock,
  lookupWorkosKeyBindingMock,
  convexQueryMock,
  convexMutationMock,
} = vi.hoisted(() => ({
  validateGuestTokenMock: vi.fn(),
  validateApiKeyMock: vi.fn(),
  resolveUserByExternalIdMock: vi.fn(),
  lookupWorkosKeyBindingMock: vi.fn(),
  convexQueryMock: vi.fn(),
  convexMutationMock: vi.fn(),
}));

vi.mock("../../../services/guest-token.js", () => ({
  validateGuestTokenDetailedAsync: validateGuestTokenMock,
}));

// WorkOS API-key seams — only reached by `sk_` bearers (none here), but the
// auth middleware imports them at module load, so stub them out.
vi.mock("../../../services/workos-client.js", () => ({
  getWorkOSClient: () => ({
    apiKeys: { createValidation: validateApiKeyMock },
  }),
}));
vi.mock("../../../services/identity.js", () => ({
  resolveUserByExternalId: resolveUserByExternalIdMock,
}));
vi.mock("../../../services/workos-key-bindings.js", () => ({
  lookupWorkosKeyBinding: lookupWorkosKeyBindingMock,
}));

vi.mock("convex/browser", () => ({
  ConvexHttpClient: vi.fn().mockImplementation(function () {
    return {
      setAuth: vi.fn(),
      query: convexQueryMock,
      mutation: convexMutationMock,
    };
  }),
}));

vi.mock("../../../utils/org-model-config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../utils/org-model-config.js")>()),
  resolveOrgModelConfig: vi.fn(),
}));

import { resolveOrgModelConfig } from "../../../utils/org-model-config.js";
import v1Routes from "../index.js";

function makeApp(): Hono {
  const app = new Hono();
  app.route("/api/v1", v1Routes);
  return app;
}

function request(
  method: string,
  path: string,
  opts: { body?: unknown; token?: string | null } = {},
): Promise<Response> {
  const { body, token = "tok" } = opts;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return Promise.resolve(
    makeApp().request(path, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
  );
}

/** Convex document-id-shaped ids for the routes that check id shape. */
const HOST_ID = "h1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
const IMAGE_ID = "img1xxxxxxxxxxxxxxxxxxxxxxxxxxxx";

const ENV_ROW = {
  environmentId: "env1",
  projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  name: "Staging",
  description: "Staging bundle",
  hostId: "h1",
  serverAttachmentId: "sa1",
  skillSelection: { mode: "explicit" as const, skillIds: ["sk1"] },
  pluginVersionIds: ["pv1"],
  revision: 3,
  createdAt: 1,
  updatedAt: 2,
};

const ARCHIVED_ROW = { ...ENV_ROW, archivedAt: 99, revision: 4 };

const RESOLVED_ROW = {
  environmentRef: { environmentId: "env1", name: "Staging", revision: 3 },
  hostId: "h1",
  hostName: "Alpha",
  hostConfigId: "hc1",
  serverAttachmentId: "sa1",
  selectedServerIds: ["s1"],
  effectiveServerIds: ["s1", "s2"],
  pluginVersions: [
    {
      pluginId: "pl1",
      pluginVersionId: "pv1",
      name: "linear",
      bundleHash: "abc",
    },
  ],
  servers: [
    { serverId: "s1", name: "one" },
    { serverId: "s2", name: "two" },
  ],
};

/** Dispatch the mocked Convex query by function name. */
function mockQuery(map: Record<string, unknown>) {
  convexQueryMock.mockImplementation(async (fn: string) =>
    fn in map ? map[fn] : null,
  );
}

/**
 * A rejection shaped like a `ConvexError`: the structured `{ code, message }`
 * rides on `.data`, which is what the route branches on.
 */
function convexError(
  code: string,
  message: string,
  details?: Record<string, string>,
): Error {
  const error = new Error(`Uncaught ConvexError: ${message}`);
  (error as unknown as { data: unknown }).data = {
    code,
    message,
    ...(details ? { details } : {}),
  };
  return error;
}

/** Args forwarded to a mocked Convex mutation. */
function mutationArgs(fn: string): Record<string, unknown> {
  const call = convexMutationMock.mock.calls.find(([name]) => name === fn);
  if (!call) throw new Error(`${fn} was not called`);
  return call[1] as Record<string, unknown>;
}

describe("v1 project environment routes", () => {
  const originalConvexUrl = process.env.CONVEX_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.CONVEX_URL = "https://convex.example.com";
    validateGuestTokenMock.mockResolvedValue({ valid: false });
  });

  afterEach(() => {
    if (originalConvexUrl) process.env.CONVEX_URL = originalConvexUrl;
    else delete process.env.CONVEX_URL;
  });

  describe("auth", () => {
    it("rejects a request with no bearer token (401)", async () => {
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
        {
          token: null,
        },
      );
      expect(res.status).toBe(401);
      expect(((await res.json()) as { code?: string }).code).toBe(
        "UNAUTHORIZED",
      );
    });

    it("denies guest callers — environments are not on the guest allowlist (401)", async () => {
      validateGuestTokenMock.mockResolvedValue({
        valid: true,
        guestId: "guest_1",
      });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
        {
          token: "guest-jwt",
        },
      );
      expect(res.status).toBe(401);
      expect(convexQueryMock).not.toHaveBeenCalled();
    });

    it("denies guest writes to the archive sub-action (401)", async () => {
      validateGuestTokenMock.mockResolvedValue({
        valid: true,
        guestId: "guest_1",
      });
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1/archive",
        { token: "guest-jwt", body: { expectedRevision: 3 } },
      );
      expect(res.status).toBe(401);
      expect(convexMutationMock).not.toHaveBeenCalled();
    });
  });

  describe("GET list", () => {
    it("lists environments in the public DTO shape (id, no environmentId leak)", async () => {
      mockQuery({ "projectEnvironments:listEnvironments": [ENV_ROW] });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { items: Record<string, unknown>[] };
      expect(body.items).toHaveLength(1);
      expect(body.items[0]).toMatchObject({
        id: "env1",
        name: "Staging",
        hostId: "h1",
        revision: 3,
        archived: false,
      });
      expect(body.items[0]).not.toHaveProperty("environmentId");
    });

    it("excludes archived rows unless includeArchived=true is asked for", async () => {
      mockQuery({ "projectEnvironments:listEnvironments": [] });
      await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
      );
      expect(convexQueryMock).toHaveBeenCalledWith(
        "projectEnvironments:listEnvironments",
        {
          projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          includeArchived: false,
        },
      );

      convexQueryMock.mockClear();
      await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments?includeArchived=true",
      );
      expect(convexQueryMock).toHaveBeenCalledWith(
        "projectEnvironments:listEnvironments",
        {
          projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          includeArchived: true,
        },
      );
    });

    it("derives `archived` from archivedAt so callers need not know the encoding", async () => {
      mockQuery({ "projectEnvironments:listEnvironments": [ARCHIVED_ROW] });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments?includeArchived=true",
      );
      const body = (await res.json()) as { items: Record<string, unknown>[] };
      expect(body.items[0]).toMatchObject({ archived: true, archivedAt: 99 });
    });
  });

  describe("GET detail", () => {
    it("returns detail and forwards the path projectId for scope enforcement", async () => {
      mockQuery({ "projectEnvironments:getEnvironment": ENV_ROW });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
      );
      expect(res.status).toBe(200);
      expect((await res.json()) as Record<string, unknown>).toMatchObject({
        id: "env1",
        name: "Staging",
      });
      // Project scope is enforced inside Convex — the route must pass projectId.
      expect(convexQueryMock).toHaveBeenCalledWith(
        "projectEnvironments:getEnvironment",
        {
          projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          environmentId: "env1",
        },
      );
    });

    it("404s when the environment is null (missing or cross-project id)", async () => {
      mockQuery({});
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
      );
      expect(res.status).toBe(404);
      expect(((await res.json()) as { code?: string }).code).toBe("NOT_FOUND");
    });

    it("maps a structured NOT_FOUND ConvexError to 404", async () => {
      convexQueryMock.mockRejectedValue(
        convexError("NOT_FOUND", "Environment not found"),
      );
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
      );
      expect(res.status).toBe(404);
    });
  });

  describe("POST create", () => {
    it("creates and returns 201 with the forwarded args", async () => {
      convexMutationMock.mockResolvedValue(ENV_ROW);
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
        {
          body: { name: "Staging", hostId: "h1" },
        },
      );
      expect(res.status).toBe(201);
      expect(mutationArgs("projectEnvironments:createEnvironment")).toEqual({
        projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        name: "Staging",
        hostId: "h1",
      });
    });

    it("rejects an unknown field rather than silently dropping it (400)", async () => {
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
        {
          body: { name: "Staging", hostId: "h1", pluginVersions: ["pv1"] },
        },
      );
      expect(res.status).toBe(400);
      expect(((await res.json()) as { code?: string }).code).toBe(
        "VALIDATION_ERROR",
      );
      expect(convexMutationMock).not.toHaveBeenCalled();
    });

    it("rejects an empty pluginVersionIds list — clearing is a PATCH null, not []", async () => {
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
        {
          body: { name: "Staging", hostId: "h1", pluginVersionIds: [] },
        },
      );
      expect(res.status).toBe(400);
      expect(convexMutationMock).not.toHaveBeenCalled();
    });

    it("accepts and forwards exact authored-skill version pins", async () => {
      convexMutationMock.mockResolvedValue(ENV_ROW);
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
        {
          body: {
            name: "Skill v1",
            hostId: "h1",
            skillSelection: {
              mode: "explicit",
              skillIds: ["sk1"],
              versionPins: [{ skillId: "sk1", versionId: "sk1-v1" }],
            },
          },
        },
      );
      expect(res.status).toBe(201);
      expect(mutationArgs("projectEnvironments:createEnvironment")).toEqual({
        projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        name: "Skill v1",
        hostId: "h1",
        skillSelection: {
          mode: "explicit",
          skillIds: ["sk1"],
          versionPins: [{ skillId: "sk1", versionId: "sk1-v1" }],
        },
      });
    });

    it("surfaces the admin gate as 403, not a misleading 404", async () => {
      convexMutationMock.mockRejectedValue(
        convexError(
          "FORBIDDEN",
          "Managing environments requires project admin (shared execution config).",
        ),
      );
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
        {
          body: { name: "Staging", hostId: "h1" },
        },
      );
      expect(res.status).toBe(403);
      expect(((await res.json()) as { code?: string }).code).toBe("FORBIDDEN");
    });

    it("hides non-membership as 404 so project existence never leaks", async () => {
      convexMutationMock.mockRejectedValue(
        convexError("FORBIDDEN", "Not authorized for this project"),
      );
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
        {
          body: { name: "Staging", hostId: "h1" },
        },
      );
      expect(res.status).toBe(404);
      expect(((await res.json()) as { code?: string }).code).toBe("NOT_FOUND");
    });
  });

  describe("PATCH update", () => {
    it("requires expectedRevision — the precondition is never inferred (400)", async () => {
      const res = await request(
        "PATCH",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
        { body: { name: "Renamed" } },
      );
      expect(res.status).toBe(400);
      expect(convexMutationMock).not.toHaveBeenCalled();
    });

    it("rejects a revision-only body with no field to change (400)", async () => {
      const res = await request(
        "PATCH",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
        { body: { expectedRevision: 3 } },
      );
      expect(res.status).toBe(400);
      expect(convexMutationMock).not.toHaveBeenCalled();
    });

    it("forwards an explicit null as a CLEAR and omits untouched fields", async () => {
      convexMutationMock.mockResolvedValue(ENV_ROW);
      const res = await request(
        "PATCH",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
        {
          body: {
            expectedRevision: 3,
            serverAttachmentId: null,
            name: "Renamed",
          },
        },
      );
      expect(res.status).toBe(200);
      const args = mutationArgs("projectEnvironments:updateEnvironment");
      expect(args).toEqual({
        projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        environmentId: "env1",
        expectedRevision: 3,
        name: "Renamed",
        serverAttachmentId: null,
      });
      // Untouched clearable fields must be ABSENT, not null — a null would
      // clear them.
      expect(args).not.toHaveProperty("skillSelection");
      expect(args).not.toHaveProperty("pluginVersionIds");
    });

    it("forwards a null skillSelection and pluginVersionIds clear", async () => {
      convexMutationMock.mockResolvedValue(ENV_ROW);
      await request(
        "PATCH",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
        {
          body: {
            expectedRevision: 3,
            skillSelection: null,
            pluginVersionIds: null,
          },
        },
      );
      const args = mutationArgs("projectEnvironments:updateEnvironment");
      expect(args.skillSelection).toBeNull();
      expect(args.pluginVersionIds).toBeNull();
    });

    it("accepts and forwards exact authored-skill version pins", async () => {
      convexMutationMock.mockResolvedValue(ENV_ROW);
      const res = await request(
        "PATCH",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
        {
          body: {
            expectedRevision: 3,
            skillSelection: {
              mode: "explicit",
              skillIds: ["sk1"],
              versionPins: [{ skillId: "sk1", versionId: "sk1-v2" }],
            },
          },
        },
      );
      expect(res.status).toBe(200);
      expect(mutationArgs("projectEnvironments:updateEnvironment")).toEqual({
        projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        environmentId: "env1",
        expectedRevision: 3,
        skillSelection: {
          mode: "explicit",
          skillIds: ["sk1"],
          versionPins: [{ skillId: "sk1", versionId: "sk1-v2" }],
        },
      });
    });

    it("maps a stale revision to 409 CONFLICT with the backend's message", async () => {
      convexMutationMock.mockRejectedValue(
        convexError(
          "CONFLICT",
          "Environment changed since you loaded it (expected revision 3, current 5). Reload and retry.",
        ),
      );
      const res = await request(
        "PATCH",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
        { body: { expectedRevision: 3, name: "Renamed" } },
      );
      expect(res.status).toBe(409);
      const body = (await res.json()) as { code?: string; message?: string };
      expect(body.code).toBe("CONFLICT");
      expect(body.message).toMatch(/current 5/);
    });

    it("maps a backend VALIDATION rejection to 400 with its message", async () => {
      convexMutationMock.mockRejectedValue(
        convexError(
          "VALIDATION",
          'Skill "notes" has supporting files, which can\'t be pinned into runs yet.',
        ),
      );
      const res = await request(
        "PATCH",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
        {
          body: {
            expectedRevision: 3,
            skillSelection: { mode: "explicit", skillIds: ["sk1"] },
          },
        },
      );
      expect(res.status).toBe(400);
      expect(((await res.json()) as { message?: string }).message).toMatch(
        /supporting files/,
      );
    });
  });

  describe("model override", () => {
    it("emits the STORED override on the DTO, never the effective model", async () => {
      // A row that carries an override and a row that inherits one must be
      // distinguishable from a list read alone — an editor cannot render
      // "Use client default" correctly otherwise.
      mockQuery({
        "projectEnvironments:listEnvironments": [
          { ...ENV_ROW, modelId: "openai/gpt-5" },
          { ...ENV_ROW, environmentId: "env2", name: "Inherits" },
        ],
      });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
      );
      const body = (await res.json()) as {
        items: Array<{ modelId?: string }>;
      };
      expect(body.items[0]!.modelId).toBe("openai/gpt-5");
      expect(body.items[1]!.modelId).toBeUndefined();
    });

    it("round-trips modelId through create", async () => {
      convexMutationMock.mockResolvedValue({
        ...ENV_ROW,
        modelId: "openai/gpt-5",
      });
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
        {
          body: { name: "Staging", hostId: "h1", modelId: "openai/gpt-5" },
        },
      );
      expect(res.status).toBe(201);
      expect(mutationArgs("projectEnvironments:createEnvironment")).toEqual({
        projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        name: "Staging",
        hostId: "h1",
        modelId: "openai/gpt-5",
      });
      expect(((await res.json()) as { modelId?: string }).modelId).toBe(
        "openai/gpt-5",
      );
    });

    it("rejects a blank modelId on create — clearing is a PATCH null", async () => {
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
        {
          body: { name: "Staging", hostId: "h1", modelId: "   " },
        },
      );
      expect(res.status).toBe(400);
      expect(convexMutationMock).not.toHaveBeenCalled();
    });

    it("forwards an explicit null modelId as a CLEAR", async () => {
      convexMutationMock.mockResolvedValue(ENV_ROW);
      await request(
        "PATCH",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
        {
          body: { expectedRevision: 3, modelId: null },
        },
      );
      expect(mutationArgs("projectEnvironments:updateEnvironment")).toEqual({
        projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        environmentId: "env1",
        expectedRevision: 3,
        modelId: null,
      });
    });

    it("omits modelId entirely when the PATCH does not mention it", async () => {
      convexMutationMock.mockResolvedValue(ENV_ROW);
      await request(
        "PATCH",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
        {
          body: { expectedRevision: 3, name: "Renamed" },
        },
      );
      expect(
        "modelId" in mutationArgs("projectEnvironments:updateEnvironment"),
      ).toBe(false);
    });

    it("carries effectiveModelId and modelSource through resolve", async () => {
      mockQuery({
        "projectEnvironments:resolveEnvironmentForLaunch": {
          ...RESOLVED_ROW,
          modelId: "openai/gpt-5",
          effectiveModelId: "openai/gpt-5",
          modelSource: "environment",
        },
      });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1/resolve",
      );
      expect(await res.json()).toMatchObject({
        modelId: "openai/gpt-5",
        effectiveModelId: "openai/gpt-5",
        modelSource: "environment",
      });
    });

    it("carries a HOST-derived effective model with no stored override", async () => {
      mockQuery({
        "projectEnvironments:resolveEnvironmentForLaunch": {
          ...RESOLVED_ROW,
          effectiveModelId: "anthropic/claude-sonnet-4-5",
          modelSource: "host",
        },
      });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1/resolve",
      );
      const body = (await res.json()) as {
        modelId?: string;
        effectiveModelId?: string;
        modelSource?: string;
      };
      // Inheriting must stay distinguishable from pinning: no stored override.
      expect(body.modelId).toBeUndefined();
      expect(body.effectiveModelId).toBe("anthropic/claude-sonnet-4-5");
      expect(body.modelSource).toBe("host");
    });

    it("maps ENV_MODEL_REQUIRED to 409 with a branchable reason", async () => {
      // The one resolution failure a caller is expected to ACT on rather than
      // display: pick a model on the environment or on its client.
      convexQueryMock.mockRejectedValue(
        convexError(
          "ENV_MODEL_REQUIRED",
          'Environment "Staging" has no model to run.',
          { environmentId: "env1", hostId: "h1", hostConfigId: "hc1" },
        ),
      );
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1/resolve",
      );
      expect(res.status).toBe(409);
      const body = (await res.json()) as {
        code?: string;
        details?: Record<string, string>;
      };
      expect(body.code).toBe("CONFLICT");
      expect(body.details).toMatchObject({
        code: "ENV_MODEL_REQUIRED",
        reason: "environment_model_required",
        hostId: "h1",
      });
    });
  });

  describe("model selection and reasoning effort", () => {
    const SELECTION = {
      modelId: "openai/gpt-5",
      source: "hosted",
      settings: { reasoningEffort: "high" },
      fallback: { provider: "none", model: "none" },
    };

    it("reports the modelSelections capability, false when the backend predates it", async () => {
      mockQuery({
        "projectEnvironments:getCapabilities": {
          modelOverrides: true,
          modelSelections: true,
        },
      });
      const on = await request(
        "GET",
        "/api/v1/projects/p1/environments/capabilities",
      );
      expect(await on.json()).toMatchObject({ modelSelections: true });

      mockQuery({
        "projectEnvironments:getCapabilities": { modelOverrides: true },
      });
      const off = await request(
        "GET",
        "/api/v1/projects/p1/environments/capabilities",
      );
      expect(await off.json()).toMatchObject({ modelSelections: false });
    });

    it("forwards a selection on create and reads it back", async () => {
      convexMutationMock.mockResolvedValue({
        ...ENV_ROW,
        modelId: "openai/gpt-5",
        modelSelection: SELECTION,
      });
      const res = await request("POST", "/api/v1/projects/p1/environments", {
        body: {
          name: "Staging",
          hostId: "h1",
          modelId: "openai/gpt-5",
          modelSelection: SELECTION,
        },
      });
      expect(res.status).toBe(201);
      expect(
        mutationArgs("projectEnvironments:createEnvironment").modelSelection,
      ).toEqual(SELECTION);
      expect(
        ((await res.json()) as { modelSelection?: unknown }).modelSelection,
      ).toEqual(SELECTION);
    });

    it("pins the selection's own model when modelId is omitted", async () => {
      convexMutationMock.mockResolvedValue(ENV_ROW);
      await request("POST", "/api/v1/projects/p1/environments", {
        body: { name: "Staging", hostId: "h1", modelSelection: SELECTION },
      });
      expect(mutationArgs("projectEnvironments:createEnvironment")).toMatchObject({
        modelId: "openai/gpt-5",
        modelSelection: SELECTION,
      });
    });

    it("refuses a selection for a different model, and an unknown effort", async () => {
      const mismatch = await request("POST", "/api/v1/projects/p1/environments", {
        body: {
          name: "Staging",
          hostId: "h1",
          modelId: "anthropic/claude-sonnet-4.5",
          modelSelection: SELECTION,
        },
      });
      expect(mismatch.status).toBe(400);
      const badEffort = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/ensure-adhoc",
        {
          body: {
            hostId: HOST_ID,
            modelSelection: {
              ...SELECTION,
              settings: { reasoningEffort: "turbo" },
            },
          },
        },
      );
      expect(badEffort.status).toBe(400);
      expect(((await badEffort.json()) as { message: string }).message).toContain(
        "modelSelection.settings.reasoningEffort",
      );
      expect(convexMutationMock).not.toHaveBeenCalled();
    });

    it("PATCH refuses a selection beside a different modelId up front", async () => {
      const res = await request("PATCH", "/api/v1/projects/p1/environments/env1", {
        body: {
          expectedRevision: 3,
          modelId: "anthropic/claude-sonnet-4.5",
          modelSelection: SELECTION,
        },
      });
      expect(res.status).toBe(400);
      expect(convexMutationMock).not.toHaveBeenCalled();
    });

    it("passes a selection through ensure-adhoc", async () => {
      convexMutationMock.mockResolvedValue({
        environment: { ...ENV_ROW, name: undefined, origin: "adhoc" },
        created: true,
      });
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/ensure-adhoc",
        { body: { hostId: HOST_ID, modelSelection: SELECTION } },
      );
      expect(res.status).toBe(200);
      expect(
        mutationArgs("projectEnvironments:ensureAdhocEnvironment"),
      ).toMatchObject({ modelId: "openai/gpt-5", modelSelection: SELECTION });
    });

    it("PATCH: a value replaces, null clears, omission leaves it alone", async () => {
      convexMutationMock.mockResolvedValue(ENV_ROW);
      await request("PATCH", "/api/v1/projects/p1/environments/env1", {
        body: { expectedRevision: 3, modelSelection: SELECTION },
      });
      expect(
        mutationArgs("projectEnvironments:updateEnvironment"),
      ).toMatchObject({ modelSelection: SELECTION });

      convexMutationMock.mockClear();
      await request("PATCH", "/api/v1/projects/p1/environments/env1", {
        body: { expectedRevision: 3, modelSelection: null },
      });
      expect(
        mutationArgs("projectEnvironments:updateEnvironment").modelSelection,
      ).toBeNull();

      convexMutationMock.mockClear();
      await request("PATCH", "/api/v1/projects/p1/environments/env1", {
        body: { expectedRevision: 3, name: "Renamed" },
      });
      expect(
        "modelSelection" in mutationArgs("projectEnvironments:updateEnvironment"),
      ).toBe(false);
    });
  });

  describe("page", () => {
    const PAGE = {
      startUrl: "https://shop.example.com/",
      approvedTools: ["webmcp:search"],
    };
    const ENV = "/api/v1/projects/p1/environments";

    it("forwards a page on create and returns the stored one", async () => {
      convexMutationMock.mockResolvedValue({ ...ENV_ROW, page: PAGE });
      const res = await request("POST", ENV, {
        body: { name: "Shop", hostId: "h1", page: PAGE },
      });
      expect(res.status).toBe(201);
      expect(
        mutationArgs("projectEnvironments:createEnvironment").page,
      ).toEqual(PAGE);
      expect(((await res.json()) as { page?: unknown }).page).toEqual(PAGE);
    });

    it("PATCH: a page replaces, null clears, and either may be the only field", async () => {
      convexMutationMock.mockResolvedValue(ENV_ROW);
      await request("PATCH", `${ENV}/env1`, {
        body: { expectedRevision: 3, page: PAGE },
      });
      expect(
        mutationArgs("projectEnvironments:updateEnvironment").page,
      ).toEqual(PAGE);
      convexMutationMock.mockClear();
      await request("PATCH", `${ENV}/env1`, {
        body: { expectedRevision: 3, page: null },
      });
      expect(
        mutationArgs("projectEnvironments:updateEnvironment").page,
      ).toBeNull();
    });

    it("refuses an approved tool that is not written webmcp:<name> (400)", async () => {
      const res = await request("POST", ENV, {
        body: {
          name: "Shop",
          hostId: "h1",
          page: { startUrl: PAGE.startUrl, approvedTools: ["search"] },
        },
      });
      expect(res.status).toBe(400);
      expect(convexMutationMock).not.toHaveBeenCalled();
    });

    it("reports the capability only when the backend publishes it", async () => {
      mockQuery({
        "projectEnvironments:getCapabilities": { environmentPage: true },
      });
      const on = await request("GET", `${ENV}/capabilities`);
      expect(
        ((await on.json()) as { environmentPage?: boolean }).environmentPage,
      ).toBe(true);
      mockQuery({ "projectEnvironments:getCapabilities": {} });
      const off = await request("GET", `${ENV}/capabilities`);
      expect(
        ((await off.json()) as { environmentPage?: boolean }).environmentPage,
      ).toBe(false);
    });
  });

  describe("store-once selections", () => {
    const LEGACY = { source: "legacy", modelId: "llama3" };

    it("computes modelId from the selection and returns the conversion marker", async () => {
      // A store-once row: no bare `modelId`, the selection is the only copy.
      convexMutationMock.mockResolvedValue({
        ...ENV_ROW,
        modelSelection: LEGACY,
        modelSelectionOrigin: "backfill",
      });
      const res = await request("POST", "/api/v1/projects/p1/environments", {
        body: { name: "Staging", hostId: "h1", modelId: "llama3" },
      });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({
        modelId: "llama3",
        modelSelection: LEGACY,
        modelSelectionOrigin: "backfill",
      });
    });

    it("sends a bare modelId as the shorthand, with no invented selection", async () => {
      convexMutationMock.mockResolvedValue(ENV_ROW);
      await request("POST", "/api/v1/projects/p1/environments", {
        body: { name: "Staging", hostId: "h1", modelId: "openai/gpt-5" },
      });
      const args = mutationArgs("projectEnvironments:createEnvironment");
      expect(args.modelId).toBe("openai/gpt-5");
      expect("modelSelection" in args).toBe(false);
    });

    it("accepts a stored legacy selection sent back verbatim, and refuses a malformed one", async () => {
      convexMutationMock.mockResolvedValue(ENV_ROW);
      const ok = await request("PATCH", "/api/v1/projects/p1/environments/env1", {
        body: { expectedRevision: 3, modelSelection: LEGACY },
      });
      expect(ok.status).toBe(200);
      expect(mutationArgs("projectEnvironments:updateEnvironment")).toMatchObject({
        modelId: "llama3",
        modelSelection: LEGACY,
      });

      convexMutationMock.mockClear();
      const bad = await request("PATCH", "/api/v1/projects/p1/environments/env1", {
        body: {
          expectedRevision: 3,
          modelSelection: { source: "legacy", modelId: "llama3", apiKey: "sk" },
        },
      });
      expect(bad.status).toBe(400);
      expect(convexMutationMock).not.toHaveBeenCalled();
    });

    it("never reports a marker without a selection beside it", async () => {
      convexMutationMock.mockResolvedValue({
        ...ENV_ROW,
        modelSelectionOrigin: "backfill",
      });
      const res = await request("POST", "/api/v1/projects/p1/environments", {
        body: { name: "Staging", hostId: "h1" },
      });
      expect(await res.json()).not.toHaveProperty("modelSelectionOrigin");
    });
  });

  describe("capabilities", () => {
    it("reports what the deployment accepts", async () => {
      mockQuery({
        "projectEnvironments:getCapabilities": {
          modelOverrides: true,
          modelMatrix: true,
          skillVersionPins: true,
        },
      });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/capabilities",
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        modelOverrides: true,
        modelMatrix: true,
        skillVersionPins: true,
      });
    });

    it("reports skillVersionPins false when the backend predates version pins", async () => {
      // A backend that HAS getCapabilities but not this flag is the ordinary
      // skew case: every flag is normalized with `=== true`, so an absent one
      // reads false rather than undefined and a client that probes it gets a
      // usable answer instead of a falsy-but-unknown.
      mockQuery({
        "projectEnvironments:getCapabilities": {
          modelOverrides: true,
          modelMatrix: true,
        },
      });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/capabilities",
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ skillVersionPins: false });
    });

    it("reports secretGrants when the backend accepts a credential grant", async () => {
      mockQuery({
        "projectEnvironments:getCapabilities": {
          modelOverrides: true,
          modelMatrix: true,
          secretGrants: true,
        },
      });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/capabilities",
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ secretGrants: true });
    });

    it("reports secretGrants false when the backend predates secret grants", async () => {
      // The skew this flag exists for: `secretSelection` reaches a backend
      // that has never heard of it and dies in a validator, with a message
      // that names neither the field nor the remedy. Absent reads FALSE, so a
      // client that probes gets a usable answer rather than undefined.
      mockQuery({
        "projectEnvironments:getCapabilities": {
          modelOverrides: true,
          modelMatrix: true,
          skillVersionPins: true,
        },
      });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/capabilities",
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ secretGrants: false });
    });

    it.each([
      ["null", null],
      ["a truthy non-boolean", "yes"],
      ["a number", 1],
    ])(
      "normalizes secretGrants %s to false rather than passing it through",
      async (_label, value) => {
        // `=== true` is the whole normalization, and the values that are NOT
        // `true` but are also not absent are where a looser check would go
        // wrong: a JSON `null` from a backend that stubs the field, or a
        // truthy string that a coercing read would call support. The client
        // spends this answer on whether to SEND `secretSelection`, so a false
        // yes buys the validator error the probe exists to prevent — and the
        // DTO must stay a boolean, not forward whatever arrived.
        mockQuery({
          "projectEnvironments:getCapabilities": {
            modelOverrides: true,
            modelMatrix: true,
            secretGrants: value,
          },
        });
        const res = await request(
          "GET",
          "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/capabilities",
        );
        expect(res.status).toBe(200);
        const body = (await res.json()) as { secretGrants: unknown };
        expect(body.secretGrants).toBe(false);
      },
    );

    it("answers false — not an error — when the deployment is too OLD", async () => {
      // ABSENCE IS THE SIGNAL. An older deployment does not export the query;
      // a 500 here would break clients that are perfectly able to fall back.
      convexQueryMock.mockRejectedValue(
        new Error(
          "Could not find public function for 'projectEnvironments:getCapabilities'",
        ),
      );
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/capabilities",
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        modelOverrides: false,
        modelMatrix: false,
      });
    });

    it("does NOT disguise an access failure as an old deployment", async () => {
      // The dangerous version of the fallback above: collapsing every error
      // into a cheerful 200 tells the caller "upgrade your platform" when the
      // real problem is that they cannot read this project.
      convexQueryMock.mockRejectedValue(
        convexError("FORBIDDEN", "Not authorized for this project"),
      );
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/capabilities",
      );
      expect(res.status).not.toBe(200);
      expect(((await res.json()) as { code?: string }).code).not.toBe(
        "VALIDATION_ERROR",
      );
    });

    it("answers a membership refusal with the same 404 as a missing project", async () => {
      // The backend's `opaqueRefusal`: one payload for "no such project" and
      // "not a member". A 403 would tell the caller the project exists.
      const refusal = new Error(
        "Uncaught ConvexError: Not authorized for this project",
      );
      (refusal as unknown as { data: unknown }).data = {
        kind: "forbidden",
        refusal: "membership",
        message: "Not authorized for this project",
      };
      convexQueryMock.mockRejectedValue(refusal);
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/capabilities",
      );
      expect(res.status).toBe(404);
      expect(((await res.json()) as { code?: string }).code).toBe("NOT_FOUND");
    });

    it("does NOT disguise an upstream outage as an old deployment", async () => {
      convexQueryMock.mockRejectedValue(new Error("fetch failed: ECONNRESET"));
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/capabilities",
      );
      expect(res.status).not.toBe(200);
    });

    it("is not mistaken for an environment id", async () => {
      // The literal segment is registered before `/:environmentId`; without
      // that ordering this reads as a lookup of an environment called
      // "capabilities" and 404s.
      mockQuery({
        "projectEnvironments:getCapabilities": { modelOverrides: true },
      });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/capabilities",
      );
      expect(res.status).toBe(200);
      expect(convexQueryMock).toHaveBeenCalledWith(
        "projectEnvironments:getCapabilities",
        { projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx" },
      );
    });
  });

  describe("archive + restore", () => {
    it("archives with the revision precondition", async () => {
      convexMutationMock.mockResolvedValue(ARCHIVED_ROW);
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1/archive",
        { body: { expectedRevision: 3 } },
      );
      expect(res.status).toBe(200);
      expect((await res.json()) as Record<string, unknown>).toMatchObject({
        archived: true,
      });
      expect(mutationArgs("projectEnvironments:archiveEnvironment")).toEqual({
        projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        environmentId: "env1",
        expectedRevision: 3,
      });
    });

    it("restores with the revision precondition", async () => {
      convexMutationMock.mockResolvedValue({ ...ENV_ROW, revision: 5 });
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1/restore",
        { body: { expectedRevision: 4 } },
      );
      expect(res.status).toBe(200);
      expect(mutationArgs("projectEnvironments:restoreEnvironment")).toEqual({
        projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
        environmentId: "env1",
        expectedRevision: 4,
      });
    });

    it("requires expectedRevision on archive (400)", async () => {
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1/archive",
        { body: {} },
      );
      expect(res.status).toBe(400);
      expect(convexMutationMock).not.toHaveBeenCalled();
    });

    it("rejects a stray field in the archive body (400)", async () => {
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1/archive",
        { body: { expectedRevision: 3, force: true } },
      );
      expect(res.status).toBe(400);
      expect(convexMutationMock).not.toHaveBeenCalled();
    });

    it("maps already-archived to 409, not 400", async () => {
      convexMutationMock.mockRejectedValue(
        convexError("CONFLICT", "Environment is already archived."),
      );
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1/archive",
        { body: { expectedRevision: 3 } },
      );
      expect(res.status).toBe(409);
    });
  });

  describe("GET resolve", () => {
    it("returns the launch resolution including plugin-contributed servers", async () => {
      mockQuery({
        "projectEnvironments:resolveEnvironmentForLaunch": RESOLVED_ROW,
      });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1/resolve",
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, any>;
      expect(body.environment).toEqual({
        id: "env1",
        name: "Staging",
        revision: 3,
      });
      expect(body.selectedServerIds).toEqual(["s1"]);
      expect(body.effectiveServerIds).toEqual(["s1", "s2"]);
      expect(body.pluginVersions).toHaveLength(1);
      expect(convexQueryMock).toHaveBeenCalledWith(
        "projectEnvironments:resolveEnvironmentForLaunch",
        {
          projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          environmentId: "env1",
        },
      );
    });

    it("maps ENV_NOT_FOUND to 404", async () => {
      convexQueryMock.mockRejectedValue(
        convexError("ENV_NOT_FOUND", "Environment not found"),
      );
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1/resolve",
      );
      expect(res.status).toBe(404);
    });

    it("maps an unresolvable pinned plugin to 409 carrying the machine code", async () => {
      convexQueryMock.mockRejectedValue(
        convexError(
          "ENV_PLUGIN_UNAVAILABLE",
          'Plugin "linear" is disabled; enable it before running.',
          { reason: "disabled" },
        ),
      );
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1/resolve",
      );
      expect(res.status).toBe(409);
      const body = (await res.json()) as {
        code?: string;
        details?: Record<string, unknown>;
      };
      expect(body.code).toBe("CONFLICT");
      // The specific ENV_* reason must survive for callers that branch on it.
      expect(body.details).toMatchObject({ code: "ENV_PLUGIN_UNAVAILABLE" });
    });

    it("maps an empty resolved server set to 409", async () => {
      convexQueryMock.mockRejectedValue(
        convexError("ENV_NO_SERVERS", "Environment resolves to no servers."),
      );
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1/resolve",
      );
      expect(res.status).toBe(409);
    });
  });

  describe("sandboxImageId boundary rename", () => {
    it("exposes the row's computerEnvironmentId as sandboxImageId in DTOs", async () => {
      mockQuery({
        "projectEnvironments:getEnvironment": {
          ...ENV_ROW,
          computerEnvironmentId: "img1",
        },
      });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
      );
      expect(res.status).toBe(200);
      const dto = (await res.json()) as Record<string, unknown>;
      expect(dto.sandboxImageId).toBe("img1");
      // The internal name never leaks.
      expect(dto).not.toHaveProperty("computerEnvironmentId");
    });

    it("create maps sandboxImageId -> computerEnvironmentId and never forwards the public name", async () => {
      convexMutationMock.mockResolvedValue(ENV_ROW);
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
        {
          body: { name: "Staging", hostId: "h1", sandboxImageId: "img1" },
        },
      );
      expect(res.status).toBe(201);
      const args = mutationArgs("projectEnvironments:createEnvironment");
      expect(args.computerEnvironmentId).toBe("img1");
      expect(args).not.toHaveProperty("sandboxImageId");
    });

    it("PATCH tri-state: null clears, value sets, omitted stays absent", async () => {
      convexMutationMock.mockResolvedValue(ENV_ROW);
      await request(
        "PATCH",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
        {
          body: { expectedRevision: 3, sandboxImageId: null },
        },
      );
      expect(
        mutationArgs("projectEnvironments:updateEnvironment")
          .computerEnvironmentId,
      ).toBeNull();

      convexMutationMock.mockClear();
      convexMutationMock.mockResolvedValue(ENV_ROW);
      await request(
        "PATCH",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
        {
          body: { expectedRevision: 3, sandboxImageId: "img2" },
        },
      );
      expect(
        mutationArgs("projectEnvironments:updateEnvironment")
          .computerEnvironmentId,
      ).toBe("img2");

      convexMutationMock.mockClear();
      convexMutationMock.mockResolvedValue(ENV_ROW);
      await request(
        "PATCH",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
        {
          body: { expectedRevision: 3, name: "Renamed" },
        },
      );
      const args = mutationArgs("projectEnvironments:updateEnvironment");
      expect(args).not.toHaveProperty("computerEnvironmentId");
      expect(args).not.toHaveProperty("sandboxImageId");
    });

    it("a sandboxImageId-only PATCH satisfies the at-least-one-field refine", async () => {
      convexMutationMock.mockResolvedValue(ENV_ROW);
      const res = await request(
        "PATCH",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
        { body: { expectedRevision: 3, sandboxImageId: "img1" } },
      );
      expect(res.status).toBe(200);
    });

    it("rejects blank and whitespace-only ids (matches the published minLength/pattern)", async () => {
      for (const value of ["", "   "]) {
        convexMutationMock.mockClear();
        const created = await request(
          "POST",
          "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments",
          {
            body: { name: "Staging", hostId: "h1", sandboxImageId: value },
          },
        );
        expect(created.status).toBe(400);
        expect(convexMutationMock).not.toHaveBeenCalled();

        const patched = await request(
          "PATCH",
          "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1",
          { body: { expectedRevision: 3, sandboxImageId: value } },
        );
        expect(patched.status).toBe(400);
        expect(convexMutationMock).not.toHaveBeenCalled();
      }
    });

    it("resolve exposes the pin as sandboxImageId when the backend carries it", async () => {
      mockQuery({
        "projectEnvironments:resolveEnvironmentForLaunch": {
          ...RESOLVED_ROW,
          computerEnvironmentId: "img1",
        },
      });
      const res = await request(
        "GET",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1/resolve",
      );
      expect(res.status).toBe(200);
      const dto = (await res.json()) as Record<string, unknown>;
      expect(dto.sandboxImageId).toBe("img1");
      expect(dto).not.toHaveProperty("computerEnvironmentId");
    });
  });

  describe("POST /environments/ensure-adhoc", () => {
    const ADHOC_ROW = {
      environmentId: "env-adhoc",
      projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
      origin: "adhoc" as const,
      hostId: HOST_ID,
      revision: 1,
      createdAt: 1,
      updatedAt: 1,
    };

    it.each([
      ["openai/gpt-5-nano", 200],
      ["custom:team:chat", 200],
      ["vendor/router", 200],
      ["local:latest", 200],
      ["custom:team:unknown", 400],
      ["missing/model", 400],
    ] as const)("checks Swarm model %s before ensuring", async (modelId, status) => {
      vi.mocked(resolveOrgModelConfig).mockResolvedValue({
        providers: [
          { providerKey: "custom:team", modelIds: ["chat"] },
          { providerKey: "openrouter", selectedModels: ["vendor/router"] },
          { providerKey: "ollama", modelIds: ["local:latest"] },
        ],
      });
      convexMutationMock.mockResolvedValue({ environment: ADHOC_ROW, created: true });
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/ensure-adhoc",
        { body: { hostId: HOST_ID, modelId, validateSwarmModel: true } },
      );
      expect(res.status).toBe(status);
      if (status === 400) {
        expect(await res.text()).toContain(modelId);
        expect(convexMutationMock).not.toHaveBeenCalled();
      } else {
        expect(convexMutationMock).toHaveBeenCalledWith(
          "projectEnvironments:ensureAdhocEnvironment",
          { projectId: ADHOC_ROW.projectId, hostId: HOST_ID, modelId },
        );
      }
    });

    it("keeps explicit none distinct from omission on the same client", async () => {
      convexMutationMock.mockResolvedValue({ environment: ADHOC_ROW, created: true });
      for (const selection of [{}, { serverSelection: { mode: "none" } }]) {
        const res = await request(
          "POST",
          "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/ensure-adhoc",
          { body: { hostId: HOST_ID, ...selection } },
        );
        expect(res.status).toBe(200);
        expect(convexMutationMock).toHaveBeenLastCalledWith(
          "projectEnvironments:ensureAdhocEnvironment",
          { projectId: ADHOC_ROW.projectId, hostId: HOST_ID, ...selection },
        );
      }
    });

    it("forwards the stack, renames sandboxImageId, and marks the row unnamed", async () => {
      convexMutationMock.mockResolvedValue({
        environment: ADHOC_ROW,
        created: true,
      });
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/ensure-adhoc",
        {
          body: {
            hostId: HOST_ID,
            sandboxImageId: IMAGE_ID,
            modelId: "anthropic/claude-haiku-4.5",
          },
        },
      );

      expect(res.status).toBe(200);
      expect(convexMutationMock).toHaveBeenCalledWith(
        "projectEnvironments:ensureAdhocEnvironment",
        {
          projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          hostId: HOST_ID,
          modelId: "anthropic/claude-haiku-4.5",
          // The public name is renamed at the boundary; the internal one must
          // not leak and the public one must not be forwarded.
          computerEnvironmentId: IMAGE_ID,
        },
      );
      const body = (await res.json()) as any;
      // EXPLICIT, so a reader can tell "unnamed by construction" from "the
      // platform forgot to send a name".
      expect(body.environment.name).toBeNull();
      expect(body.environment.adhoc).toBe(true);
      expect(body.environment.sandboxImageId).toBeUndefined();
      expect(body.created).toBe(true);
    });

    it("answers 200 with created:false on the dedupe path, not 201", async () => {
      // Get-or-create cannot honestly answer 201 when nothing was minted.
      convexMutationMock.mockResolvedValue({
        environment: ADHOC_ROW,
        created: false,
      });
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/ensure-adhoc",
        { body: { hostId: HOST_ID } },
      );
      expect(res.status).toBe(200);
      expect(((await res.json()) as any).created).toBe(false);
    });

    it("translates a deployment without ad-hoc environments into an instruction", async () => {
      convexMutationMock.mockRejectedValue(
        new Error("Could not find public function for 'projectEnvironments'"),
      );
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/ensure-adhoc",
        { body: { hostId: HOST_ID } },
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as any;
      expect(body.details.reason).toBe("ADHOC_UNAVAILABLE");
      expect(body.message).toContain("named environment");
    });

    it("rejects unknown keys rather than silently dropping them", async () => {
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/ensure-adhoc",
        { body: { hostId: HOST_ID, computerEnvironmentId: IMAGE_ID } },
      );
      expect(res.status).toBe(400);
      expect(convexMutationMock).not.toHaveBeenCalled();
    });

    // Production Convex redacts a rejected `v.id(...)` argument to the same
    // "Server Error" a crash produces, so these must never reach it.
    it.each([
      ["hostId", { hostId: "h1" }],
      ["serverAttachmentId", { hostId: HOST_ID, serverAttachmentId: "sa1" }],
      ["sandboxImageId", { hostId: HOST_ID, sandboxImageId: "img1" }],
    ])(
      "answers a malformed %s with 400 before the mutation",
      async (field, body) => {
        const res = await request(
          "POST",
          "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/ensure-adhoc",
          { body },
        );
        expect(res.status).toBe(400);
        expect(((await res.json()) as { message: string }).message).toContain(
          field,
        );
        expect(convexMutationMock).not.toHaveBeenCalled();
      },
    );

    it("answers a malformed project id with 404 before the mutation", async () => {
      const res = await request(
        "POST",
        "/api/v1/projects/p1/environments/ensure-adhoc",
        { body: { hostId: HOST_ID } },
      );
      expect(res.status).toBe(404);
      expect(convexMutationMock).not.toHaveBeenCalled();
    });
  });

  describe("POST /environments/:environmentId/name", () => {
    it("promotes in place, keeping the id every existing run points at", async () => {
      convexMutationMock.mockResolvedValue({
        ...ENV_ROW,
        environmentId: "env-adhoc",
        name: "Promoted",
        revision: 2,
      });
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env-adhoc/name",
        { body: { expectedRevision: 1, name: "Promoted" } },
      );
      expect(res.status).toBe(200);
      expect(convexMutationMock).toHaveBeenCalledWith(
        "projectEnvironments:nameEnvironment",
        {
          projectId: "p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          environmentId: "env-adhoc",
          expectedRevision: 1,
          name: "Promoted",
        },
      );
      const body = (await res.json()) as any;
      expect(body.id).toBe("env-adhoc");
      expect(body.name).toBe("Promoted");
    });

    it("requires the revision precondition, like every other mutation", async () => {
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env-adhoc/name",
        { body: { name: "Promoted" } },
      );
      expect(res.status).toBe(400);
      expect(convexMutationMock).not.toHaveBeenCalled();
    });

    it("passes the backend's refusal through for an already-named row", async () => {
      convexMutationMock.mockRejectedValue(
        convexError(
          "CONFLICT",
          "This environment already has a name. Rename it from the Environments list.",
        ),
      );
      const res = await request(
        "POST",
        "/api/v1/projects/p1xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx/environments/env1/name",
        { body: { expectedRevision: 3, name: "Nope" } },
      );
      expect(res.status).toBe(409);
    });
  });
});
