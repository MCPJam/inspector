import { Context } from "hono";
import { expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import {
  previewCatalogHash,
  type TargetManager,
  resolveRoundTarget,
  verifyRoundTarget,
  roundPair,
} from "../climb-target.js";
import { submitRound, preflightRoundCell } from "../climb-io.js";
import { registerRound, type ExperimentLaunch } from "../climb-launch.js";

const control = {
  kind: "preview" as const,
  serverId: "search",
  buildId: "search-001",
  catalogHash: "a".repeat(64),
};
const candidate = { ...control, serverId: "preview", buildId: "search-002" };
const request: ExperimentLaunch = {
  version: 1,
  climbId: "experiment",
  requestKey: "one",
  baselineRunId: "original",
  parentRunId: "unchanged",
  mockServerId: candidate.serverId,
  mockVersion: 0,
  kind: "change",
  summary: "Shorter search results",
  aimKey: "tokens",
  removals: [],
  pair: { control, candidate, planHash: "plan", controlRunId: "unchanged" },
};

async function check(
  arm: ExperimentLaunch,
  version: string,
  readOnlyHint = true,
) {
  const server = new McpServer({ name: "search", version });
  server.registerTool(
    "search",
    { annotations: { readOnlyHint } },
    async () => ({ content: [{ type: "text", text: "Result" }] }),
  );
  const client = new Client({ name: "MCPJam", version: "1" });
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  await client.connect(local);
  try {
    const catalogHash = previewCatalogHash((await client.listTools()).tools);
    const pair = {
      control: { ...control, catalogHash },
      candidate: { ...candidate, catalogHash },
      planHash: "plan",
      controlRunId: arm.pair?.controlRunId,
    };
    return await verifyRoundTarget(
      { ...arm, pair },
      {
        restrictToolCalls() {},
        listTools(id) {
          expect(id).toBe(arm.mockServerId);
          return client.listTools();
        },
        getInitializationInfo() {
          return { serverVersion: client.getServerVersion() };
        },
      },
    );
  } finally {
    await Promise.all([client.close(), server.close()]);
  }
}

it("checks each fresh search connection and refuses a changed build after execution", async () => {
  await expect(
    check(
      {
        ...request,
        kind: "baseline",
        mockServerId: control.serverId,
        pair: { control, candidate, planHash: "plan" },
      },
      control.buildId,
    ),
  ).resolves.toBe(control.buildId);
  await expect(check(request, candidate.buildId)).resolves.toBe(
    candidate.buildId,
  );
  await expect(check(request, "search-003")).rejects.toThrow(
    "registered target",
  );
  await expect(check(request, candidate.buildId, false)).rejects.toThrow(
    "read-only",
  );
});
it("never turns a preview into a mock pin or accepts a URL", () => {
  expect(resolveRoundTarget(request)).not.toHaveProperty("mockPin");
  expect(
    roundPair.safeParse({
      ...request.pair,
      candidate: { ...candidate, url: "https://preview.example.com" },
    }).success,
  ).toBe(false);
  expect(() =>
    resolveRoundTarget({ ...request, mockServerId: control.serverId }),
  ).toThrow();
  expect(() => resolveRoundTarget({ ...request, pair: undefined })).toThrow();
});
it("preserves the pinned mock route and rejects version substitution", () => {
  const mock = { kind: "mock" as const, serverId: "mock", mockVersion: 1 };
  const change = {
    ...request,
    mockServerId: "mock",
    mockVersion: 2,
    pair: {
      planHash: "plan",
      control: mock,
      candidate: { ...mock, mockVersion: 2 },
      controlRunId: "unchanged",
    },
  };
  expect(resolveRoundTarget(change).mockPin).toEqual({
    mockServerId: "mock",
    mockVersion: 2,
  });
  expect(() => resolveRoundTarget({ ...change, mockVersion: 3 })).toThrow();
});

it("refuses changed schemas, missing names, another build and pagination at invocation", async () => {
  const tools = [
    {
      name: "search",
      annotations: { readOnlyHint: true },
      inputSchema: { type: "object" },
    },
  ];
  const pin = { ...candidate, catalogHash: previewCatalogHash(tools) };
  let call: Parameters<TargetManager["restrictToolCalls"]>[0] | undefined;
  await verifyRoundTarget(
    { ...request, pair: { ...request.pair!, candidate: pin } },
    {
      getInitializationInfo: () => ({
        serverVersion: { version: pin.buildId },
      }),
      listTools: async () => ({ tools }),
      restrictToolCalls(guard) {
        call = guard;
      },
    },
  );
  const invoke = (
    name: string,
    catalog: Parameters<NonNullable<typeof call>>[3],
    version = pin.buildId,
  ) => call!(pin.serverId, name, version, catalog);
  invoke("search", { tools });
  expect(() => invoke("other", { tools })).toThrow();
  expect(() => invoke("search", { tools }, "other")).toThrow();
  expect(() => invoke("search", { tools, nextCursor: "next" })).toThrow();
  expect(() => invoke("search", { tools: [...tools, ...tools] })).toThrow();
  tools[0].inputSchema.type = "string";
  expect(() => invoke("search", { tools })).toThrow();
});

vi.mock("../climb-io.js", () => ({
  submitRound: vi.fn(),
  preflightRoundCell: vi.fn(),
}));

it("only the winning caller can recheck its own iteration with the original executor", async () => {
  const c = new Context(new Request("https://example.test"));
  const submit = vi.mocked(submitRound);
  submit.mockResolvedValueOnce({ number: 2, ownsExecution: false })
    .mockResolvedValueOnce({ number: 2, ownsExecution: true });
  expect(await registerRound(c, request, "r", "member")).not.toHaveProperty("preflight");
  const receipt = await registerRound(c, request, "r", "member");
  if (!("preflight" in receipt)) throw new Error("Missing preflight");
  const signal = new AbortController().signal;
  const identity = { runId: "r", iterationId: "i" };
  await expect(receipt.preflight({ ...identity, runId: "other" }, signal)).rejects.toThrow();
  await expect(receipt.preflight(identity, AbortSignal.abort())).rejects.toThrow();
  expect(preflightRoundCell).not.toHaveBeenCalled();
  vi.mocked(preflightRoundCell).mockRejectedValue(new Error("Stopped"));
  await expect(receipt.preflight(identity, signal)).rejects.toThrow("Stopped");
  expect(preflightRoundCell).toHaveBeenCalledWith("member", {
    ...identity, climbId: request.climbId, executorId: submit.mock.calls[1][1].executorId,
  });
});
