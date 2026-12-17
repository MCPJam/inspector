import { expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import {
  resolveRoundTarget,
  verifyRoundTarget,
  roundPair,
} from "../climb-target.js";
import type { ExperimentLaunch } from "../climb-launch.js";

const control = {
  kind: "preview" as const,
  serverId: "search",
  buildId: "search-001",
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
    return await verifyRoundTarget(arm, {
      listTools(id) {
        expect(id).toBe(arm.mockServerId);
        return client.listTools();
      },
      getInitializationInfo() {
        return { serverVersion: client.getServerVersion() };
      },
    });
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
