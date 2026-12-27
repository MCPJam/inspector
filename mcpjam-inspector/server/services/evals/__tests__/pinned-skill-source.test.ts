/**
 * A run's harness copies carry each captured server skill's capture, as the
 * run's set holds it, so a harness's skill tools serve it as MCPJam's agent
 * does in the same run.
 */
import { describe, expect, it } from "vitest";
import { sha256HexOfText } from "@mcpjam/sdk";
import { buildPinnedSkillSource } from "../pinned-skill-source";
import { RunPluginSnapshotError } from "../run-plugin-snapshot";
import {
  authoredPin,
  EVAL_PLUGIN_VERSIONS,
  pluginPin,
  preparedRunSkills,
  SERVER_SKILL_FILE,
  serverPin,
  serverPinWithFile,
} from "../../../test/support/skill-delivery";

describe("buildPinnedSkillSource", () => {
  it("stamps a server skill's copy with its capture, under the set's ref", async () => {
    const run = await preparedRunSkills();
    const [library, plugin, server] = run.pinnedSkillSource.harnessSkills;
    expect(library?.server).toBeUndefined();
    expect(plugin?.server).toBeUndefined();
    expect(server?.server).toEqual({
      serverSkillId: "ss_docs_search",
      versionId: "ssv_docs_search_2",
      serverId: "srv_docs",
      serverLabel: "Docs",
      ref: "docs/search",
      skillUri: "skill://docs/search",
      versionNumber: 2,
      capturedAt: 1_700_000_000_000,
      contentSha256: await sha256HexOfText(serverPin().content),
    });
  });

  it("takes the set's ref when it had to disambiguate one", async () => {
    // A plugin named like the server holds the server skill's ref: the set
    // keeps the plugin's and suffixes the server's.
    const run = await buildPinnedSkillSource({
      pins: [
        pluginPin({ modelRef: "docs/search", name: "search" }),
        serverPin(),
      ],
      pluginVersions: [
        { pluginId: "plg_docs", pluginVersionId: "plv_docs_1", name: "docs" },
      ],
      pluginServers: [],
      effectiveServerIds: ["srv_docs"],
    });
    const ref = run.pinnedSkillSource.set.serverSkills[0]?.ref;
    expect(ref).toMatch(/^docs\/search~/);
    expect(run.pinnedSkillSource.harnessSkills[1]?.server?.ref).toBe(ref);
  });

  it("records each supporting file's captured size, which a read re-checks", async () => {
    const withFile = await serverPinWithFile();
    const run = await preparedRunSkills([authoredPin(), withFile]);
    expect(run.pinnedSkillSource.harnessSkills[1]?.server?.fileSizes).toEqual({
      [SERVER_SKILL_FILE.path]: Buffer.byteLength(SERVER_SKILL_FILE.content),
    });
  });

  it.each(["name", "description", "content"] as const)(
    "rejects a captured skill with a tampered %s before preparing either runtime",
    async (field) => {
      const pin = await serverPinWithFile();
      await expect(
        preparedRunSkills([{ ...pin, [field]: "changed" }]),
      ).rejects.toBeInstanceOf(RunPluginSnapshotError);
    },
  );

  it("does not accept a raw body digest as a stored pin hash", async () => {
    const pin = serverPin();
    await expect(
      preparedRunSkills([
        { ...pin, contentHash: await sha256HexOfText(pin.content) },
      ]),
    ).rejects.toBeInstanceOf(RunPluginSnapshotError);
  });

  it("keeps the copies a swarm target passes in, stamping the server skill's on a copy of it", async () => {
    // As the swarm runner fetches them: SKILL.md only, under the served hash,
    // which a copy rebuilt from the pins would not carry.
    const pins = [pluginPin(), serverPin()];
    const copies = pins.map(({ name, description, content }) => ({
      name,
      description,
      content,
      contentHash: `served-${name}`,
    }));
    const run = await buildPinnedSkillSource({
      pins,
      harnessSkills: copies,
      pluginVersions: EVAL_PLUGIN_VERSIONS,
      pluginServers: [],
      effectiveServerIds: ["srv_docs"],
      reportsFailure: false,
    });
    expect(run.pinnedSkillSource.harnessSkills.map((copy) => copy.contentHash)).toEqual([
      "served-summarize",
      "served-search",
    ]);
    expect(run.pinnedSkillSource.harnessSkills[0]?.server).toBeUndefined();
    expect(run.pinnedSkillSource.harnessSkills[1]?.server).toMatchObject({
      serverSkillId: "ss_docs_search",
      serverId: "srv_docs",
      ref: "docs/search",
    });
    // The caller's copy is not stamped in place: a cached fetch is shared.
    expect(copies[1]).not.toHaveProperty("server");
  });
});
