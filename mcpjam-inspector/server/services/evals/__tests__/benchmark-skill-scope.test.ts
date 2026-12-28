import { describe, expect, it, vi } from "vitest";
import { canonicalDigest } from "@mcpjam/sdk/contract";
import {
  getDefaultClientCapabilities,
  MCPClientManager,
  withSkillsExtensionCapability,
} from "@mcpjam/sdk";
import { startSkillsFixture } from "../../../../../sdk/tests/support/skills-fixture.js";
import { prepareChatV2 } from "../../../utils/chat-v2-orchestration.js";
import {
  setManagerAuthorizedCredentials,
  setManagerConnections,
} from "../../../utils/mcp-connections.js";
import {
  makeServerSkillWire,
  sha256,
} from "../../../test/support/server-skill-wire.js";
import { resolveTurnSkills } from "../../environments/turn-skills.js";
import {
  observeBenchmarkSkillScope,
  preparePreviewSkillTurn,
} from "../preview-skill-turn.js";
import type { BenchmarkSkillScope } from "../benchmark-skill-scope.js";

const target = {
  enabled: true,
  serverId: "orders",
  serverName: "Orders",
  excludedUris: [],
  turnIndex: 0,
} as const;

const endpoint = "https://orders.example.com/mcp";
function setup(manager: MCPClientManager, url = endpoint) {
  const access = {
    environmentId: "env",
    target: { endpointDigest: canonicalDigest({ url, authMethod: "none" }) },
    authorize: vi.fn(async () => {}),
  };
  const observe = (excludedUris: string[] = []) =>
    observeBenchmarkSkillScope({
      manager,
      target: { ...target, excludedUris },
      access,
    });
  const plan = resolveTurnSkills({
    source: { kind: "none" },
    runtime: { kind: "agent" },
  });
  const turn = (approved: BenchmarkSkillScope, modelContextTokens?: number) =>
    preparePreviewSkillTurn({
      target: { ...target, benchmark: { ...access, approved } },
      manager,
      plan,
      modelContextTokens,
      selectedServers: [target.serverId],
    });
  return { access, observe, plan, turn };
}

async function wire(options: Parameters<typeof makeServerSkillWire>[0] = {}) {
  const manager = Object.assign(await makeServerSkillWire(options), {
    getServerConfig: vi.fn(() => ({ url: endpoint })),
    hasServer: () => true,
    listServers: () => [target.serverId],
  });
  return { manager, ...setup(manager) };
}

describe("reviewed Benchmark skills", () => {
  it("checks a paged A/A/B scope and reads only the approved file on demand over MCP", async () => {
    const root = "fixture/order-lookup";
    const file = "routing.md";
    const server = await startSkillsFixture({
      skills: [
        {
          root,
          name: "order-lookup",
          description: "Find an order.",
          body: "Read routing.md.",
          files: [{ path: file, content: "Alpha" }],
        },
        {
          root: "fixture/address",
          name: "address",
          description: "Check an address.",
          body: "Check.",
        },
      ],
      pageSize: 1,
      listTtlMs: 60_000,
      resourceTtlMs: 60_000,
    });
    const manager = new MCPClientManager();
    const { access, observe, plan, turn } = setup(manager, String(server.url));
    const reads = () =>
      server.received.filter((r) => r.method === "resources/read");
    try {
      await manager.connectToServer(target.serverId, {
        url: server.url,
        clientCapabilities: withSkillsExtensionCapability(
          getDefaultClientCapabilities(),
        ),
      });
      const first = await observe();
      expect(first.skills.map((s) => s.uri)).toEqual([
        server.uriFor("fixture/address"),
        server.uriFor(root),
      ]);
      expect(first.skills[1]).toMatchObject({
        metadataDigest: await sha256(
          JSON.stringify({
            description: "Find an order.",
            name: "order-lookup",
          }),
        ),
        files: expect.arrayContaining([
          {
            uri: `skill://${root}/${file}`,
            size: 5,
            digest: await sha256("Alpha"),
          },
        ]),
      });
      expect(await observe()).toEqual(first);
      expect(
        server.received.filter((r) => r.method === "skills/list"),
      ).toHaveLength(4);
      expect(reads()).toHaveLength(0);
      const prepare = (approved: BenchmarkSkillScope) =>
        prepareChatV2({
          mcpClientManager: manager,
          selectedServers: [target.serverId],
          modelDefinition: {
            id: "synthetic",
            name: "Synthetic",
            provider: "custom",
          },
          systemPrompt: "Test",
          skills: plan,
          previewSkillTarget: { ...target, benchmark: { ...access, approved } },
        });
      const a = await prepare(first);
      const invoke = async (result: typeof a, name: string) => {
        const execute = result.allTools[name]?.execute;
        if (!execute) throw new Error("Missing skill tool");
        return execute(
          {
            name: "orders/order-lookup",
            ...(name === "readSkillFile" && { path: file }),
          },
          { toolCallId: "call", messages: [], context: undefined },
        );
      };
      expect(a.enhancedSystemPrompt).not.toContain("Alpha");
      expect(await invoke(a, "loadSkill")).toContain("Read routing.md.");
      expect(await invoke(a, "readSkillFile")).toContain("Alpha");
      const history = a.previewSkillEvidence?.();
      expect(history?.reads).toHaveLength(2);
      server.editFile(root, file, "Bravo");
      await expect(turn(first)).rejects.toThrow(/changed after approval/);
      expect(reads()).toHaveLength(2);
      expect(await invoke(a, "readSkillFile")).not.toContain("Alpha");
      expect(a.previewSkillEvidence?.().reads.at(-1)?.status).toBe("changed");
      const next = await observe();
      expect(next.skills[1].manifestDigest).not.toBe(
        first.skills[1].manifestDigest,
      );
      const b = await prepare(next);
      expect(await invoke(b, "loadSkill")).toContain("Read routing.md.");
      expect(await invoke(b, "readSkillFile")).toContain("Bravo");
      expect(history?.reads.at(-1)?.digest).toBe(await sha256("Alpha"));
      expect(b.previewSkillEvidence?.().reads.at(-1)?.digest).toBe(
        await sha256("Bravo"),
      );
      access.authorize.mockRejectedValue(new Error("private credential"));
      const count = reads().length;
      for (const name of ["loadSkill", "readSkillFile"]) {
        const reply = await invoke(b, name);
        expect(reply).toContain("Review Benchmark access");
        expect(reply).not.toContain("private credential");
      }
      expect(reads()).toHaveLength(count);
      expect(server.methods()).not.toContain("skills/get");
    } finally {
      await manager.disconnectAllServers();
      await server.close();
    }
  });

  it("accepts a complete empty response but refuses incomplete evidence", async () => {
    const { observe, turn, manager } = await wire({ emptySkills: true });
    const approved = await observe();
    expect(approved.skills).toEqual([]);
    expect((await turn(approved)).snapshot().discovery).toBe("complete");
    manager.listServerSkills
      .mockResolvedValueOnce({ skills: [], nextCursor: "next" })
      .mockRejectedValueOnce(new Error("private server failure"));
    await expect(turn(approved)).rejects.toMatchObject({
      evidence: { discovery: "partial", reads: [] },
    });
    manager.listServerSkills.mockRejectedValueOnce(new Error("offline"));
    await expect(observe()).rejects.toMatchObject({
      evidence: { discovery: "error" },
    });
  });

  it.each([
    { description: "Changed text" },
    { description: "Handle  refunds." },
    { description: "Handle refunds.", metadata: { version: "2" } },
  ])(
    "rejects frontmatter edits even when the manifest still matches %j",
    async (fields) => {
      const { observe, turn, manager } = await wire();
      const approved = await observe();
      const listing = await manager.listServerSkills(target.serverId);
      manager.listServerSkills.mockResolvedValue({
        skills: listing.skills.map((skill) => ({
          ...skill,
          frontmatter: { name: "refunds", ...fields },
        })),
      });
      await expect(turn(approved)).rejects.toThrow(/changed after approval/);
      expect(manager.readResource).not.toHaveBeenCalled();
    },
  );

  it("keeps sizes, exclusions and environment identity in the approval", async () => {
    const { observe, turn } = await wire();
    const approved = await observe();
    const changed = structuredClone(approved);
    changed.skills[0].files[0].size = 0;
    for (const scoped of [
      changed,
      { ...approved, environmentId: "different" },
      { ...approved, excludedUris: [approved.skills[0].uri] },
      { ...approved, accountRef: "server:other" },
    ])
      await expect(turn(scoped)).rejects.toThrow(/changed after approval/);
    await expect(observe(["skill://orders/SKILL.md?secret"])).rejects.toThrow(
      /excluded/,
    );
  });

  it("keeps omitted skills out of the tool lookup and preserves their evidence", async () => {
    const { observe, turn } = await wire();
    const result = await turn(await observe(), 10);
    expect(result.plan.set.liveServerSkills).toBeUndefined();
    expect(result.snapshot().skills[0].delivery).toBe("omitted");
  });

  it("records reviewed files in URI order, regardless of the server's listing order", async () => {
    const { observe, turn, manager } = await wire();
    const approved = await observe();
    const listing = await manager.listServerSkills(target.serverId);
    manager.listServerSkills.mockResolvedValue({
      skills: listing.skills.map((skill) => ({
        ...skill,
        resources: Array.isArray(skill.resources)
          ? [...skill.resources].reverse()
          : skill.resources,
      })),
    });
    const result = await turn(approved);
    expect(result.snapshot().skills).toEqual(
      approved.skills.map((skill) => ({ ...skill, delivery: "delivered" })),
    );
  });

  it("denies an account change while a resource is in flight", async () => {
    const { manager, observe, turn } = await wire();
    const approved = await observe();
    const result = await turn(approved);
    vi.mocked(manager.readResource).mockImplementationOnce(
      async (_, { uri }) => {
        setManagerAuthorizedCredentials(manager, { orders: "new" });
        return { contents: [{ uri, text: "private" }] };
      },
    );
    const read = result.plan.set.liveServerSkills?.skills[0].readFresh;
    if (!read) throw new Error("Missing reviewed reader");
    await expect(read(approved.skills[0].uri)).rejects.toThrow(/server/);
  });

  it("refuses moved endpoints and explicit or delivered credentials without an account ID", async () => {
    const { manager, observe, turn } = await wire();
    const approved = await observe();
    const result = await turn(approved);
    const read = result.plan.set.liveServerSkills?.skills[0].readFresh;
    if (!read) throw new Error("Missing reviewed reader");
    for (const config of [
      { url: "https://new.example.com/mcp" },
      {
        url: endpoint,
        requestInit: { headers: { Authorization: "Bearer changed" } },
      },
      { url: endpoint, accessToken: "changed" },
      { url: endpoint, baseFetch: vi.fn(), credentialSource: "mcpjam-backend" },
      { url: endpoint, baseFetch: vi.fn(), credentialHeaderNames: ["X-Key"] },
    ]) {
      manager.getServerConfig.mockReturnValue(config);
      await expect(observe()).rejects.toThrow(/connection/);
      await expect(read(approved.skills[0].uri)).rejects.toThrow(/connection/);
    }
    expect(manager.calls).toEqual(["skills/list", "skills/list"]);
  });

  it("refuses account and capability changes before listing", async () => {
    const { manager, observe } = await wire();
    setManagerAuthorizedCredentials(manager, { orders: "credential" });
    await expect(observe()).rejects.toThrow(/server/);
    setManagerAuthorizedCredentials(manager, {});
    setManagerConnections(manager, {
      orders: [
        {
          serverId: "orders",
          key: "orders",
          label: "alias",
          connectionId: "other",
        },
      ],
    });
    await expect(observe()).rejects.toThrow(/server/);
    expect(manager.calls).toEqual([]);
    const inactive = await wire({ inactiveServers: ["orders"] });
    await expect(inactive.observe()).rejects.toThrow(/support/);
    expect(inactive.manager.calls).toEqual([]);
  });
});
