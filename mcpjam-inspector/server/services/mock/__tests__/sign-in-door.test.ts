/**
 * The route behind a mock token: tasks belong to the person the token names,
 * so they outlive a token refresh; the backend's functions get the delegated
 * bearer, never the mock token; and live calls use the real-server account
 * the sign-in chose at consent, or fail without falling back to another.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../config.js")>()),
  HOSTED_MODE: true,
}));
vi.mock("../../../routes/web/auth.js", () => ({
  buildConvexAuthHeaders: (_caller: unknown, bearer: string) => ({ Authorization: `Bearer ${bearer}` }),
  createAuthorizedManager: vi.fn(),
}));

import { MCPClientManager } from "@mcpjam/sdk";
import type { MockDefinition, MockTaskRecord, MockTaskStore } from "@mcpjam/sdk/mocks";
import { createAuthorizedManager } from "../../../routes/web/auth.js";
import { startTicketHttp, type RunningTicketServer } from "../../../routes/mcp/__tests__/helpers/ticket-server.js";
import type { TokenAnswer } from "../auth-backend.js";
import type { MockRealAccount } from "../backend.js";
import { openAuthorizedReal, type OpenReal } from "../connection.js";
import type { MockDialProfile } from "../registry.js";
import { serveMock, type MockDoor } from "../route.js";
import { resolvedMock } from "./helpers.js";

const definition: MockDefinition = {
  auth: { scopes: [{ name: "tickets", description: "Read and work tickets" }], baseScopes: ["tickets"] },
  tools: {
    lookup_ticket: {
      answer: { from: "saved", cases: [{ when: { id: "123" }, result: { content: [{ type: "text", text: "saved 123" }] } }] },
    },
    slow_job: {
      inputSchema: { type: "object", properties: {} },
      answer: { from: "saved", cases: [{ task: true, result: { content: [{ type: "text", text: "job done" }] } }] },
    },
  },
};

/** Which person each mock token names: two tokens for Ann, as after a refresh. */
const PEOPLE: Record<string, string> = { "token-ann-1": "ann", "token-ann-2": "ann", "token-bob": "bob" };
let account: MockRealAccount | undefined;
let storeBearers: string[];
let tasks: Map<string, MockTaskRecord>;
let ticket: RunningTicketServer & { url: string };
let opened: Array<{ realAccount?: MockRealAccount }>;

const taskStore: MockTaskStore = {
  create: async (record) => void tasks.set(`${record.owner}|${record.taskId}`, record),
  get: async (owner, taskId) => tasks.get(`${owner}|${taskId}`),
  list: async (owner) => [...tasks.values()].filter((task) => task.owner === owner),
  update: async (owner, taskId, patch) => {
    const found = tasks.get(`${owner}|${taskId}`);
    if (!found) return undefined;
    const next = { ...found, ...patch } as MockTaskRecord;
    tasks.set(`${owner}|${taskId}`, next);
    return next;
  },
};

const resolveToken = async ({ token }: { token: string }): Promise<TokenAnswer> => ({
  resolved: {
    // The listing pinned at save, which discovery serves while live calls cannot be made.
    ...resolvedMock({ definition, baseServerId: "real1", discovery: { tools: [{ name: "lookup_ticket", inputSchema: { type: "object" } }] } }),
    ...(account && { realAccount: account }),
  },
  signIn: { userId: PEOPLE[token], orgId: "org1", subject: `sub-${PEOPLE[token]}`, scopes: ["tickets"] },
});

const open: OpenReal = async ({ resolved }) => {
  opened.push({ realAccount: resolved.realAccount });
  return { manager: new MCPClientManager({}, { lazyConnect: true }), config: { url: ticket.url } };
};

const door = (token: string): MockDoor => ({
  kind: "mock-token",
  profile: { timeoutMs: 5_000 },
  resolveCredential: token,
  downstreamBearer: async ({ workosUserId }) => `delegated-${workosUserId}`,
});

const serve = (token: string) => (request: Request) =>
  serveMock(request, "mock1", door(token), {
    resolveToken,
    open,
    check: async () => ({ allowed: true }),
    taskStore: ({ bearer }) => {
      void bearer().then((value) => storeBearers.push(value));
      return taskStore;
    },
  });

async function rpc(token: string, method: string, params: object, id = 1) {
  const response = await serve(token)(
    new Request("https://app.test/api/web/mock-mcp/mock1", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    }),
  );
  const text = await response.text();
  const line = text.split("\n").find((l) => l.startsWith("data:"));
  return JSON.parse(line ? line.slice(5) : text) as { result?: any; error?: any };
}

beforeEach(async () => {
  process.env.MCPJAM_INSPECTOR_PUBLIC_URL = "https://app.test";
  account = undefined;
  storeBearers = [];
  tasks = new Map();
  opened = [];
  ticket = await startTicketHttp();
});
afterEach(async () => {
  delete process.env.MCPJAM_INSPECTOR_PUBLIC_URL;
  await ticket.close();
});

describe("tasks behind a mock token", () => {
  it("survive a token refresh, stay out of another person's reach, and use the delegated bearer", async () => {
    const created = await rpc("token-ann-1", "tools/call", { name: "slow_job", arguments: {}, task: { ttl: 60_000 } });
    const taskId = created.result.task.taskId as string;
    expect([...tasks.values()][0].owner).toBe("ann");

    const polled = await rpc("token-ann-2", "tasks/get", { taskId }, 2);
    expect(polled.result.taskId).toBe(taskId);
    const result = await rpc("token-ann-2", "tasks/result", { taskId }, 3);
    expect(JSON.stringify(result.result)).toContain("job done");

    const theirs = await rpc("token-bob", "tasks/get", { taskId }, 4);
    expect(theirs.error).toBeDefined();
    expect(new Set(storeBearers)).toEqual(new Set(["delegated-ann", "delegated-bob"]));
  });
});

describe("live calls with the sign-in's real-server account", () => {
  const lookup = (id: string) => rpc("token-ann-1", "tools/call", { name: "lookup_ticket", arguments: { id } });

  it("use the pinned account", async () => {
    account = { connectionId: "conn-work", name: "Work", state: "ok" };
    const answered = await lookup("456");
    expect(answered.result.isError).not.toBe(true);
    expect(ticket.store.dispatches).toEqual([{ tool: "lookup_ticket", arguments: { id: "456" } }]);
    expect(opened).toEqual([{ realAccount: account }]);
  });

  it.each([
    ["removed", "was removed"],
    ["needs-reconnect", "needs reconnecting"],
  ] as const)("fail as a tool error, with no fallback, when the account %s", async (state, words) => {
    account = { connectionId: "conn-work", name: "Work", state, serverName: "Acme Orders" };
    const answered = await lookup("456");
    expect(answered.result.isError).toBe(true);
    expect(answered.result.content[0].text).toBe(
      `Live calls to Acme Orders use your account Work, which ${words}. Sign in to the mock again to choose another account.`,
    );
    expect(opened).toEqual([]);
    expect(ticket.store.dispatches).toEqual([]);
  });

  it("use the default account when the sign-in names none", async () => {
    const answered = await lookup("456");
    expect(answered.result.isError).not.toBe(true);
    expect(opened).toEqual([{ realAccount: undefined }]);
  });
});

describe("opening the real server", () => {
  const authorized = vi.mocked(createAuthorizedManager);
  const openWith = async (realAccount?: MockRealAccount, profile: MockDialProfile = { timeoutMs: 5_000 }) => {
    authorized.mockResolvedValueOnce({
      manager: { disconnectAllServers: async () => undefined },
      authorizedServerConfigs: { real1: { url: "https://real.test/mcp" } },
    } as never);
    await openAuthorizedReal({
      resolved: { ...resolvedMock({ baseServerId: "real1" }), ...(realAccount && { realAccount }) },
      caller: { workosUserId: "ann" },
      bearerToken: "delegated-ann",
      profile,
    });
    return authorized.mock.calls.at(-1)?.[7];
  };

  it("pins the sign-in's account by its connection", async () => {
    const options = await openWith({ connectionId: "conn-work", name: "Work", state: "ok" });
    expect(options?.connectionIds).toEqual({ real1: "conn-work" });
  });

  it("pins nothing without one", async () => {
    const options = await openWith();
    expect(options?.connectionIds).toBeUndefined();
    expect(options).not.toHaveProperty("advertiseSkillsExtension");
  });

  it("passes skill defaults without replacing the host's exact capabilities", async () => {
    for (const clientCapabilities of [undefined, { elicitation: {} }]) {
      const options = await openWith(undefined, { timeoutMs: 5_000, advertiseSkillsExtension: true, clientCapabilities });
      expect(options?.advertiseSkillsExtension).toBe(true);
      expect(authorized.mock.calls.at(-1)?.[6]).toEqual(clientCapabilities);
    }
  });
});

describe("MCPJam's own dialer with a stored sign-in", () => {
  const inProcess = (token: string, workosUserId?: string, pinnedVersion?: number): MockDoor => ({
    kind: "in-process",
    grant: token,
    signIn: true,
    pinnedVersion,
    bearerToken: `own-${workosUserId ?? "dialer"}`,
    caller: {
      authMethod: "authkit_jwt",
      ...(workosUserId && { workosUserId }),
    },
    projectId: "proj1",
    profile: { timeoutMs: 5_000 },
  });
  const call = async (mockDoor: MockDoor, resolve: typeof resolveToken = resolveToken) => {
    const response = await serveMock(
      new Request("https://app.test/api/web/mock-mcp/mock1", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "lookup_ticket", arguments: { id: "456" } } }),
      }),
      "mock1",
      mockDoor,
      {
        resolveToken: resolve,
        open,
        check: async () => ({ allowed: true }),
        taskStore: ({ bearer }) => {
          void bearer().then((value) => storeBearers.push(value));
          return taskStore;
        },
      },
    );
    return { status: response.status, text: await response.text() };
  };

  it("sends the token to the token door only and serves the person with the dialer's own bearer", async () => {
    const answered = await call(inProcess("token-ann-1", "ann"));
    expect(answered.status).toBe(200);
    expect(answered.text).toContain('\\"status\\":\\"open\\"');
    expect(storeBearers).toEqual(["own-ann"]);
  });

  it("resolves the pinned version with the initial and refreshed sign-in", async () => {
    const resolve = vi.fn(resolveToken);
    for (const token of ["token-ann-1", "token-ann-2"]) {
      const answered = await call(inProcess(token, "ann", 2), resolve);
      expect(answered.status).toBe(200);
      expect(resolve).toHaveBeenLastCalledWith(expect.objectContaining({ token, version: 2 }));
    }
  });

  it("refuses a different version before serving a signed-in round", async () => {
    const answered = await call(inProcess("token-ann-2", "ann", 3));
    expect(answered.status).toBe(403);
    expect(opened).toEqual([]);
    expect(storeBearers).toEqual([]);
  });

  it("refuses a token that names someone other than the dialer", async () => {
    const answered = await call(inProcess("token-bob", "ann"));
    expect(answered.status).toBe(403);
    expect(JSON.parse(answered.text).error.data.mockCode).toBe("mock_forbidden");
    expect(opened).toEqual([]);
  });

  it("refuses a dialer with no user id", async () => {
    const answered = await call(inProcess("token-ann-1"));
    expect(answered.status).toBe(403);
    expect(JSON.parse(answered.text).error.data.mockCode).toBe("mock_forbidden");
    expect(opened).toEqual([]);
    expect(storeBearers).toEqual([]);
  });
});
