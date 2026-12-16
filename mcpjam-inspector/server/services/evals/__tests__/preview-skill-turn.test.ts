import { describe, expect, it, vi } from "vitest";
import { listMockSkills } from "@mcpjam/sdk/mocks";
import {
  prepareChatV2,
  type PrepareChatV2Options,
} from "../../../utils/chat-v2-orchestration.js";
import { resolveTurnSkills } from "../../environments/turn-skills.js";
import {
  makeServerSkillWire,
  SKILL_URI,
  FILE_URI,
  FILE_TEXT,
  MARKDOWN,
  BODY,
  sha256,
  type ServerSkillWireOptions,
} from "../../../test/support/server-skill-wire.js";
import type { PreviewSkillTarget } from "../preview-skill-turn.js";

const target: PreviewSkillTarget = {
  enabled: true,
  serverId: "srv",
  serverName: "Acme",
  turnIndex: 0,
  excludedUris: [],
};
const account = {
  serverId: "srv",
  connectionId: "blue",
  key: "srv-blue",
  label: "Blue",
};

async function setup(options: ServerSkillWireOptions = {}) {
  const manager = Object.assign(await makeServerSkillWire(options), {
    hasServer: vi.fn(() => true),
    getInitializationInfo: vi.fn(),
    listTools: vi.fn(async () => ({ tools: [] })),
    getToolsForAiSdk: vi.fn(async () => ({})),
    getToolsForAiSdkByServer: vi.fn(async () => ({
      "srv-blue": {},
      other: {},
    })),
    setPerRequestLogLevel: vi.fn(),
    onLogMessage: vi.fn(),
  });
  const prepare = (overrides: Partial<PrepareChatV2Options> = {}) =>
    prepareChatV2({
      mcpClientManager: manager,
      selectedServers: ["srv"],
      modelDefinition: {
        id: "synthetic",
        name: "Synthetic",
        provider: "custom",
      },
      systemPrompt: "Test",
      skills: resolveTurnSkills({
        source: { kind: "none" },
        runtime: { kind: "agent" },
      }),
      previewSkillTarget: target,
      ...overrides,
    });
  return { manager, prepare };
}

async function listed(text = FILE_TEXT) {
  return {
    ttlMs: 0,
    cacheScope: "private",
    skills: await listMockSkills(
      {
        resources: {
          [SKILL_URI]: { text: MARKDOWN },
          [FILE_URI]: { text },
        },
      },
      [],
    ),
  };
}

async function call(
  result: Awaited<ReturnType<typeof prepareChatV2>>,
  name: string,
  input: Record<string, string>,
) {
  const execute = result.allTools[name]?.execute;
  if (!execute) throw new Error("Missing tool: " + name);
  return execute(input, { toolCallId: "test", messages: [] });
}

describe("built-in preview skill turns", () => {
  it("uses the run's connection for discovery and verified reads, not the base server", async () => {
    const { manager, prepare } = await setup();
    manager.listServerSkills.mockResolvedValue(await listed());
    const turn = await prepare({ connectionsByServerId: { srv: [account] } });
    expect(manager.listServerSkills).toHaveBeenCalledWith(
      "srv-blue",
      undefined,
      expect.objectContaining({ cacheMode: "bypass" }),
    );
    expect(turn.enhancedSystemPrompt).toContain("**acme/refunds**");
    const before = turn.previewSkillEvidence?.();
    expect(before).toMatchObject({
      serverName: "Acme",
      turnIndex: 0,
      discovery: "complete",
      skills: [
        {
          uri: SKILL_URI,
          manifestDigest: expect.stringMatching(/^[a-f0-9]{64}$/),
          delivery: "delivered",
          files: [
            { uri: SKILL_URI, digest: await sha256(MARKDOWN) },
            { uri: FILE_URI, digest: await sha256(FILE_TEXT) },
          ],
        },
      ],
      reads: [],
    });
    expect(manager.readResource).not.toHaveBeenCalled();
    expect(await call(turn, "loadSkill", { name: "acme/refunds" })).toContain(
      BODY,
    );
    expect(
      await call(turn, "readSkillFile", {
        name: "acme/refunds",
        path: "scripts/run.py",
      }),
    ).toContain(FILE_TEXT);
    expect(
      vi.mocked(manager.readResource).mock.calls.map(([id]) => id),
    ).toEqual(["srv-blue", "srv-blue"]);
    expect(before?.reads).toEqual([]);
    expect(turn.previewSkillEvidence?.().reads).toEqual([
      {
        skillUri: SKILL_URI,
        uri: SKILL_URI,
        digest: await sha256(MARKDOWN),
        status: "verified",
        cache: "no-store",
      },
      {
        skillUri: SKILL_URI,
        uri: FILE_URI,
        digest: await sha256(FILE_TEXT),
        status: "verified",
        cache: "no-store",
      },
    ]);
  });
  it.each(["body", "companion"])(
    "never counts an oversized %s as exposed",
    async (part) => {
      const size = 256 * 1024 + 1;
      const { manager, prepare } = await setup(
        part === "body" ? { hugeBody: size } : {},
      );
      if (part === "companion") {
        const text = "x".repeat(size);
        manager.listServerSkills.mockResolvedValue(await listed(text));
        vi.mocked(manager.readResource).mockResolvedValue({
          contents: [{ uri: FILE_URI, text }],
        });
      }
      const turn = await prepare();
      const output =
        part === "body"
          ? await call(turn, "loadSkill", { name: "acme/refunds" })
          : await call(turn, "readSkillFile", {
              name: "acme/refunds",
              path: "scripts/run.py",
            });
      expect(output).toContain("too_large_for_prompt");
      expect(turn.previewSkillEvidence?.().reads).toEqual([
        {
          uri: part === "body" ? SKILL_URI : FILE_URI,
          skillUri: SKILL_URI,
          status: "error",
          cache: part === "body" ? "unknown" : "no-store",
        },
      ]);
    },
  );

  it.each(["?v=2", "#private"])(
    "does not forward a URI with %s",
    async (suffix) => {
      const { manager, prepare } = await setup();
      const listing = await listed();
      manager.listServerSkills.mockResolvedValue(
        JSON.parse(
          JSON.stringify(listing).replaceAll(SKILL_URI, SKILL_URI + suffix),
        ),
      );
      const evidence = (await prepare()).previewSkillEvidence?.();
      expect(evidence).toMatchObject({
        discovery: "partial",
        skills: [],
        reads: [],
      });
      expect(JSON.stringify(evidence)).not.toContain(suffix);
    },
  );

  it("does not opt in ordinary runs or silently substitute accounts", async () => {
    const { manager, prepare } = await setup();
    expect(
      (await prepare({ previewSkillTarget: undefined })).previewSkillEvidence,
    ).toBeUndefined();
    await expect(
      prepare({
        connectionsByServerId: {
          srv: [account, { ...account, key: "other", connectionId: "other" }],
        },
      }),
    ).rejects.toThrow(/one account/);
    expect(manager.calls).toEqual([]);
  });
  it("rejects unsupported connections instead of recording zero", async () => {
    const { prepare } = await setup({ active: false });
    await expect(prepare()).rejects.toThrow(/does not support/);
  });
  it.each([SKILL_URI, FILE_URI])("keeps %s exclusions out of the prompt and both file tools", async (uri) => {
    const { prepare, manager } = await setup();
    const turn = await prepare({
      previewSkillTarget: { ...target, excludedUris: [uri] },
    });
    expect(turn.previewSkillEvidence?.().skills[0]?.delivery).toBe("filtered");
    expect(turn.enhancedSystemPrompt).not.toContain("acme/refunds");
    expect(turn.allTools.loadSkill).toBeUndefined();
    expect(turn.allTools.readSkillFile).toBeUndefined();
    expect(manager.calls).toEqual(["skills/list"]);
  });
  it("separates prompt limits from reads by URI and refuses unlisted URIs", async () => {
    const { prepare, manager } = await setup();
    const turn = await prepare({
      modelDefinition: {
        name: "Small",
        id: "small",
        provider: "custom",
        contextLength: 10,
      },
    });
    expect(turn.enhancedSystemPrompt).not.toContain("**acme/refunds**");
    expect(turn.previewSkillEvidence?.().skills[0]?.delivery).toBe("omitted");
    await call(turn, "loadSkill", { uri: "skill://other/SKILL.md" });
    expect(manager.calls).toEqual(["skills/list"]);
    expect(await call(turn, "loadSkill", { uri: SKILL_URI })).toContain(BODY);
    expect(turn.previewSkillEvidence?.().reads[0]?.status).toBe("verified");
  });
  it("keeps a complete listing when later reads exceed the evidence limit", async () => {
    const { prepare } = await setup();
    const turn = await prepare();
    for (let i = 0; i < 257; i++) {
      await call(turn, "loadSkill", { uri: SKILL_URI });
    }
    const saved = turn.previewSkillEvidence?.();
    expect(saved?.reads).toHaveLength(256);
    expect(saved).toMatchObject({ discovery: "complete", readsTruncated: true });
  });

  it("distinguishes zero, failure, malformed entries and interrupted pagination", async () => {
    const { prepare, manager } = await setup();
    manager.listServerSkills
      .mockResolvedValueOnce({ skills: [] })
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({ skills: [{ uri: "bad" }] })
      .mockResolvedValueOnce({ ...(await listed()), nextCursor: "" })
      .mockRejectedValueOnce(new Error("offline"));
    for (const discovery of ["complete", "error", "partial", "partial"]) {
      const result = await prepare();
      expect(result.previewSkillEvidence?.()).toMatchObject({
        discovery,
        skills: [],
        reads: [],
      });
    }
  });
  it("does not reuse a previous turn's read or substitute old bytes under a changed digest", async () => {
    const { prepare, manager } = await setup();
    manager.listServerSkills
      .mockResolvedValueOnce(await listed())
      .mockResolvedValueOnce(await listed("changed"));
    const first = await prepare();
    const input = { name: "acme/refunds", path: FILE_URI };
    await call(first, "readSkillFile", input);
    const next = await prepare({
      previewSkillTarget: { ...target, turnIndex: 1 },
    });
    expect(next.previewSkillEvidence?.().reads).toEqual([]);
    expect(next.previewSkillEvidence?.().skills[0]?.manifestDigest).not.toEqual(
      first.previewSkillEvidence?.().skills[0]?.manifestDigest,
    );
    expect(await call(next, "readSkillFile", input)).not.toContain(FILE_TEXT);
    expect(next.previewSkillEvidence?.().reads).toEqual([
      {
        uri: FILE_URI,
        skillUri: SKILL_URI,
        status: "changed",
        cache: "no-store",
      },
    ]);
    expect(first.previewSkillEvidence?.().reads[0]?.status).toBe("verified");
  });
  it("does not report changed markdown as a verified read", async () => {
    const { prepare } = await setup({ tamper: true });
    const turn = await prepare();
    await call(turn, "loadSkill", { name: "acme/refunds" });
    expect(turn.previewSkillEvidence?.().reads[0]).toMatchObject({
      status: "changed",
      uri: SKILL_URI,
    });
  });
});
