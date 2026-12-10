/**
 * The skill a skill-tool call's span names (KES-1075). Each tool resolves a
 * call once, and `execute` and the span read that one target, so the span
 * names the skill `execute` loaded, listed or refused, and nothing when it
 * resolved none.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MCPClientManager } from "@mcpjam/sdk";
import {
  buildLiveEffectiveCapabilities,
  withLiveServerSkills,
  type EffectiveCapabilitySet,
} from "../../../services/environments/effective-capabilities";
import {
  FILE_TEXT,
  FILE_URI,
  MARKDOWN,
  makeServerSkillWire,
  sha256,
  SKILL_URI,
} from "../../../test/support/server-skill-wire";
import { toolSkillSpanField, type ToolSkill } from "@/shared/tool-skill";
import { getEffectiveSkillToolsAndPrompt } from "../effective-skill-tools";
import { listLiveServerSkills } from "../live-server-skills";

const ONE_SERVER = [{ serverId: "srv1", serverLabel: "Acme Billing" }];
const TWO_SERVERS = [
  { serverId: "srv1", serverLabel: "Acme Billing" },
  { serverId: "srv2", serverLabel: "Acme Support" },
];
const REF = "acme-billing/refunds";
const LISTED: ToolSkill = { name: "refunds", uri: SKILL_URI, serverId: "srv1" };

type Tools = Record<string, unknown>;

/** What `execute` returns and what the span records, for one call. */
async function call(
  tools: Tools,
  name: string,
  input: unknown,
  messages: unknown[] = [],
): Promise<{ text: string; skill: ToolSkill | undefined }> {
  const tool = tools[name] as {
    execute: (input: unknown, options: unknown) => Promise<unknown>;
  };
  const skill = toolSkillSpanField(tool, input).skill;
  const text = String(await tool.execute(input, { toolCallId: "c", messages }));
  return { text, skill };
}

async function liveTools(
  wire: MCPClientManager,
  servers = ONE_SERVER,
  own: EffectiveCapabilitySet = buildLiveEffectiveCapabilities({}),
): Promise<Tools> {
  const live = await listLiveServerSkills(wire, servers);
  if (!live) throw new Error("No selected server declares the extension.");
  return getEffectiveSkillToolsAndPrompt(withLiveServerSkills(own, live))
    .tools as Tools;
}

const base = {
  description: "d",
  aggregateHash: "agg",
  files: [] as never[],
};
const LIBRARY = {
  ...base,
  ref: "deploy",
  skillId: "sk_d",
  name: "deploy",
  content: "# Deploy",
  channels: [],
};
const PLUGIN = (plugin: string) => ({
  ...base,
  ref: `${plugin}/summarize`,
  skillId: `sk_${plugin}`,
  name: "summarize",
  content: `${plugin} body`,
  plugin: {
    pluginId: plugin,
    pluginVersionId: `${plugin}_v`,
    name: plugin,
    bundleHash: "abcd1234",
  },
});
const LOCAL = {
  ...base,
  ref: "local/notes",
  skillId: "sk_l",
  name: "notes",
  content: "# Notes",
  directory: "/home/u/skills/notes",
};

async function captured(content: string, storedOf: string) {
  return {
    ...base,
    ref: "acme/refunds",
    skillId: "server_skill_1",
    name: "refunds",
    content,
    contentSha256: await sha256(storedOf),
    serverId: "server_1",
    serverLabel: "Acme Billing",
    skillUri: SKILL_URI,
    versionId: "version_1",
    versionNumber: 3,
    capturedAt: 1,
  };
}

function setTools(overrides: Partial<EffectiveCapabilitySet>): Tools {
  return getEffectiveSkillToolsAndPrompt({
    ...buildLiveEffectiveCapabilities({}),
    ...overrides,
  }).tools as Tools;
}

afterEach(() => vi.restoreAllMocks());

describe("loadSkill: the skill each origin names", () => {
  it("a listed server skill: name, URI and server", async () => {
    const { text, skill } = await call(
      await liveTools(await makeServerSkillWire()),
      "loadSkill",
      { name: REF },
    );
    expect(text).toContain('> Origin: MCP server "Acme Billing"');
    expect(skill).toEqual(LISTED);
  });

  it("an unlisted URI with one provider: URI and server, no name", async () => {
    const uri = "skill://acme/other/SKILL.md";
    const wire = await makeServerSkillWire({ serveUnlisted: uri });
    const { skill } = await call(await liveTools(wire), "loadSkill", { uri });
    expect(wire.calls).toContain(`skills/get:${uri}`);
    expect(skill).toEqual({ uri, serverId: "srv1" });
  });

  it("a captured server skill: name, URI and server", async () => {
    const tools = setTools({ serverSkills: [await captured("BODY", "BODY")] });
    const { text, skill } = await call(tools, "loadSkill", {
      name: "acme/refunds",
    });
    expect(text).toContain("BODY");
    expect(skill).toEqual({
      name: "refunds",
      uri: SKILL_URI,
      serverId: "server_1",
    });
  });

  it.each([
    ["a Library skill", { standaloneSkills: [LIBRARY] }, "deploy", "deploy"],
    [
      "a plugin skill, by its SKILL.md name",
      { pluginSkills: [PLUGIN("alpha")] },
      "alpha/summarize",
      "summarize",
    ],
    ["a local skill", { localSkills: [LOCAL] }, "local/notes", "notes"],
  ])("%s: its name only", async (_label, overrides, ref, name) => {
    const { skill } = await call(setTools(overrides), "loadSkill", {
      name: ref,
    });
    expect(skill).toEqual({ name });
  });

  it("names the same skill on a live turn, through the set", async () => {
    const tools = await liveTools(await makeServerSkillWire(), ONE_SERVER, {
      ...buildLiveEffectiveCapabilities({}),
      standaloneSkills: [LIBRARY],
    });
    expect((await call(tools, "loadSkill", { name: "deploy" })).skill).toEqual({
      name: "deploy",
    });
  });

  it.each([
    ["an ambiguous bare name", { name: "summarize" }, "ambiguous"],
    ["an unknown ref", { name: "nope" }, "not found"],
    ["an invalid ref", { name: "Not A Ref!" }, "Invalid skill reference"],
  ])("%s: the refusal, and no skill", async (_label, input, refusal) => {
    const tools = setTools({ pluginSkills: [PLUGIN("alpha"), PLUGIN("beta")] });
    const { text, skill } = await call(tools, "loadSkill", input);
    expect(text).toContain(refusal);
    expect(skill).toBeUndefined();
  });

  it("malformed input names no skill and does not throw", async () => {
    const live = await liveTools(await makeServerSkillWire());
    const tools = setTools({ standaloneSkills: [LIBRARY] });
    for (const input of [{ name: 5 }, null, "deploy"]) {
      expect(toolSkillSpanField(tools.loadSkill, input)).toEqual({});
      expect(toolSkillSpanField(live.loadSkill, input)).toEqual({});
    }
    // Valid but empty: the tool's own refusal, and no skill.
    expect(await call(live, "loadSkill", {})).toEqual({
      text: expect.stringContaining("pass either `name`"),
      skill: undefined,
    });
  });
});

describe("loadSkill: mixed inputs, as execute resolves them", () => {
  it("a name beside a URI no single server serves: the set answers, not found, no skill", async () => {
    const tools = await liveTools(await makeServerSkillWire(), TWO_SERVERS);
    const { text, skill } = await call(tools, "loadSkill", {
      name: "acme-billing/refunds",
      uri: "skill://somewhere/else/SKILL.md",
    });
    expect(text).toContain("not found");
    expect(skill).toBeUndefined();
  });

  it("a ref passed as `uri` is the listed skill", async () => {
    const { skill } = await call(
      await liveTools(await makeServerSkillWire()),
      "loadSkill",
      { uri: REF },
    );
    expect(skill).toEqual(LISTED);
  });

  it("a URI two servers list: refused without a hint, that server with one", async () => {
    const tools = await liveTools(await makeServerSkillWire(), TWO_SERVERS);
    const refused = await call(tools, "loadSkill", { uri: SKILL_URI });
    expect(refused.text).toContain(
      "could not be resolved to a single connected server",
    );
    expect(refused.skill).toBeUndefined();
    for (const [server, serverId] of [
      ["acme-billing", "srv1"],
      ["acme-support", "srv2"],
      // A hint may also be the server's label or its id.
      ["Acme Support", "srv2"],
      ["srv1", "srv1"],
    ]) {
      const hinted = await call(tools, "loadSkill", { uri: SKILL_URI, server });
      expect(hinted.text).not.toContain("Error");
      expect(hinted.skill).toEqual({ ...LISTED, serverId });
    }
  });
});

describe("refusals still name the skill and server (Q1)", () => {
  it("a captured skill whose bytes miss the stored digest", async () => {
    const tools = setTools({ serverSkills: [await captured("BODY", "else")] });
    const { text, skill } = await call(tools, "loadSkill", {
      name: "acme/refunds",
    });
    expect(text).toContain("digest_mismatch");
    expect(skill).toEqual({
      name: "refunds",
      uri: SKILL_URI,
      serverId: "server_1",
    });
  });

  it("a listed skill MCPJam declines to load", async () => {
    const tools = await liveTools(
      await makeServerSkillWire({ noResources: true }),
    );
    const { text, skill } = await call(tools, "loadSkill", { name: REF });
    expect(text).toMatch(/^Error/);
    expect(skill).toEqual(LISTED);
  });

  it("a read refused because the manifest changed since the load", async () => {
    const loaded = (
      await call(await liveTools(await makeServerSkillWire()), "loadSkill", {
        name: REF,
      })
    ).text;
    const history = [
      {
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId: "c1",
            toolName: "loadSkill",
            output: { type: "text", value: loaded },
          },
        ],
      },
    ];
    const changed = await makeServerSkillWire();
    changed.listServerSkills.mockImplementation(async () => ({
      skills: [
        {
          uri: SKILL_URI,
          frontmatter: { name: "refunds", description: "Handle refunds." },
          resources: [
            { uri: SKILL_URI, digest: `sha256:${await sha256(MARKDOWN)}` },
            { uri: FILE_URI, digest: `sha256:${await sha256(FILE_TEXT)}` },
            {
              uri: "skill://acme/refunds/new.py",
              digest: `sha256:${"0".repeat(64)}`,
            },
          ],
        },
      ],
    }));
    const later = await liveTools(changed);
    const read = await call(
      later,
      "readSkillFile",
      { name: REF, path: FILE_URI },
      history,
    );
    expect(read.text).toContain("manifest_changed");
    expect(read.skill).toEqual({ ...LISTED, resource: FILE_URI });
  });
});

describe("the file tools", () => {
  it("a listed server skill: listing names it, a read adds the path", async () => {
    const tools = await liveTools(await makeServerSkillWire());
    expect((await call(tools, "listSkillFiles", { name: REF })).skill).toEqual(
      LISTED,
    );
    const read = await call(tools, "readSkillFile", {
      name: REF,
      path: FILE_URI,
    });
    expect(read.text).toContain("print('refund')");
    expect(read.skill).toEqual({ ...LISTED, resource: FILE_URI });
  });

  it("a path shaped like a URI loses its user info, query and fragment", () => {
    const skill = toolSkillSpanField(
      {
        _skillForInput: () => ({
          name: "refunds",
          resource: "skill://me:pw@acme/refunds/a.md?x=1#top",
        }),
      },
      {},
    ).skill;
    expect(skill?.resource).toBe("skill://acme/refunds/a.md");
  });

  it("a Library skill's read: its name and the path as passed", async () => {
    const tools = setTools({
      standaloneSkills: [
        {
          ...LIBRARY,
          files: [
            {
              path: "scripts/go.sh",
              size: 5,
              url: null,
              read: async () => new TextEncoder().encode("echo\n"),
            },
          ],
        },
      ],
    });
    const read = await call(tools, "readSkillFile", {
      name: "deploy",
      path: "scripts/go.sh",
    });
    expect(read.text).toContain("echo");
    expect(read.skill).toEqual({ name: "deploy", resource: "scripts/go.sh" });
    // A path the skill does not have is still the one the model asked for.
    const missing = await call(tools, "readSkillFile", {
      name: "deploy",
      path: "../etc/passwd",
    });
    expect(missing.text).toContain("is not a supporting file");
    expect(missing.skill).toEqual({
      name: "deploy",
      resource: "../etc/passwd",
    });
  });

  it("an unknown skill names none", async () => {
    const tools = setTools({ standaloneSkills: [LIBRARY] });
    expect(
      (await call(tools, "listSkillFiles", { name: "nope" })).skill,
    ).toBeUndefined();
    expect(
      (await call(tools, "readSkillFile", { name: "nope", path: "a.md" }))
        .skill,
    ).toBeUndefined();
  });
});
