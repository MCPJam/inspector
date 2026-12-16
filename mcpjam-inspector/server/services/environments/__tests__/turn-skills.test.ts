import { describe, expect, it } from "vitest";
import {
  planWithLiveServerSkills,
  resolveTurnSkills,
  toSkillsAtTurn,
  turnRuntime,
  turnSkillsFromLegacySource,
  type TurnSkills,
} from "../turn-skills";
import {
  buildLiveEffectiveCapabilities,
  type RuntimeStandaloneSkill,
} from "../effective-capabilities";
import { sessionTurnSkills } from "../../sessionSimulation/session-skills";
import { listLiveServerSkills } from "../../../utils/computers/live-server-skills";
import {
  makeServerSkillWire,
  SKILL_URI,
  type ServerSkillWireOptions,
} from "../../../test/support/server-skill-wire";
import {
  agentLoads,
  agentReceives,
  authoredPin,
  namePin,
  preparedRunSkills,
  serverPin,
} from "../../../test/support/skill-delivery";

const AGENT = { kind: "agent" } as const;
const harness = (harnessId: string) =>
  ({ kind: "harness", harnessId }) as const;

const refs = (skills: TurnSkills) => skills.delivered.map((ref) => ref.ref);
const reasons = (skills: TurnSkills) =>
  skills.excluded.map(({ ref, reason }) => [ref.ref, reason]);

const DEPLOY: RuntimeStandaloneSkill = {
  skillId: "sk_deploy",
  ref: "deploy",
  name: "deploy",
  description: "Deploy.",
  content: "# Deploy",
  aggregateHash: "h",
  files: [],
  channels: [],
};

const LIVE_SET = buildLiveEffectiveCapabilities({ standaloneSkills: [DEPLOY] });

describe("resolveTurnSkills", () => {
  it("plans no skills for a turn without a source, on either engine", () => {
    for (const runtime of [AGENT, harness("claude-code")]) {
      const skills = resolveTurnSkills({ source: { kind: "none" }, runtime });
      expect(skills).toMatchObject({
        runtime,
        delivered: [],
        excluded: [],
        serverSkillsVia: "none",
        agent: null,
      });
    }
  });

  it("plans no skills for a run that froze none", async () => {
    const run = await preparedRunSkills([]);
    const skills = resolveTurnSkills({
      source: run.pinnedSkillSource,
      runtime: AGENT,
    });
    expect(skills.agent).toBeNull();
    expect(skills.delivered).toEqual([]);
    expect(await agentReceives(skills)).toEqual({ listed: [], tools: [] });
  });

  it("serves a run with plugin, file or server pins through the ref tools", async () => {
    const run = await preparedRunSkills();
    const skills = resolveTurnSkills({
      source: run.pinnedSkillSource,
      runtime: AGENT,
    });
    expect(skills.agent).toEqual({ kind: "frozen" });
    expect(skills.set).toBe(run.pinnedSkillSource.set);
    expect(refs(skills)).toEqual([
      "release-notes",
      "acme/summarize",
      "docs/search",
    ]);
  });

  it("serves bare-name pins from before plugins through the same ref tools", async () => {
    const run = await preparedRunSkills([namePin("deploy"), namePin("triage")]);
    const skills = resolveTurnSkills({
      source: run.pinnedSkillSource,
      runtime: AGENT,
    });
    expect(skills.agent).toEqual({ kind: "frozen" });
    expect(refs(skills)).toEqual(["deploy", "triage"]);
    expect(skills.serverSkillsVia).toBe("agent-tools");
    const received = await agentReceives(skills);
    expect(received.listed).toEqual(["deploy", "triage"]);
    expect(received.tools).toContain("loadSkill");
  });

  it("reports a pin another skill's ref already holds as a name collision", async () => {
    const run = await preparedRunSkills([
      authoredPin(),
      namePin("release-notes", { skillId: "sk_other_release_notes" }),
    ]);
    const skills = resolveTurnSkills({
      source: run.pinnedSkillSource,
      runtime: AGENT,
    });
    expect(skills.delivered.map((ref) => ref.skillId)).toEqual([
      "sk_release_notes",
    ]);
    expect(
      skills.excluded.map(({ ref, reason }) => [ref.skillId, reason]),
    ).toEqual([["sk_other_release_notes", "name-collision"]]);
  });

  describe("a skill list over the model's budget", () => {
    // 1,000 tokens leave the list 80 characters: one skill and its line.
    const budget = { modelContextTokens: 1_000 };
    const longDescription = "x".repeat(45);
    const pins = ["alpha", "bravo", "charlie"].map((name) =>
      namePin(name, { description: longDescription }),
    );
    const unlisted = (skills: TurnSkills) =>
      skills.delivered
        .filter((ref) => ref.omittedFromCatalog)
        .map((ref) => ref.ref);

    // The model is not told about a skill the list leaves out, but its tools
    // load it when named, as when the person asks for it or picks it with `/`.
    it("still delivers the skills the list leaves out", async () => {
      const run = await preparedRunSkills(pins);
      const skills = resolveTurnSkills({
        source: run.pinnedSkillSource,
        runtime: AGENT,
        ...budget,
      });
      expect(refs(skills)).toEqual(["alpha", "bravo", "charlie"]);
      expect(unlisted(skills)).toEqual(["bravo", "charlie"]);
      expect(skills.excluded).toEqual([]);
      expect((await agentReceives(skills, budget)).listed).toEqual(["alpha"]);
      expect(await agentLoads(skills, "charlie", budget)).toBe(
        "# Skill: charlie\n\n# charlie",
      );
    });

    it("still delivers a skill with files that the list leaves out", async () => {
      const run = await preparedRunSkills([
        ...pins,
        authoredPin({ description: longDescription }),
      ]);
      const skills = resolveTurnSkills({
        source: run.pinnedSkillSource,
        runtime: AGENT,
        ...budget,
      });
      expect(refs(skills)).toEqual([
        "alpha",
        "bravo",
        "charlie",
        "release-notes",
      ]);
      expect(unlisted(skills)).toEqual(["bravo", "charlie", "release-notes"]);
      expect(skills.excluded).toEqual([]);
      expect((await agentReceives(skills, budget)).listed).toEqual(["alpha"]);
      expect(await agentLoads(skills, "release-notes", budget)).toBe(
        "# Skill: release-notes\n\n# Release notes\n\nRun scripts/check.sh first.",
      );
    });

    it("records the skills the list leaves out", async () => {
      const run = await preparedRunSkills(pins);
      const rows = toSkillsAtTurn(
        resolveTurnSkills({
          source: run.pinnedSkillSource,
          runtime: AGENT,
          ...budget,
        }),
      );
      expect(rows.map((row) => row.name)).toEqual([
        "alpha",
        "bravo",
        "charlie",
      ]);
    });
  });

  it("writes a pinned run's copies to a harness box and serves its server skills through the tools", async () => {
    const run = await preparedRunSkills();
    const skills = resolveTurnSkills({
      source: run.pinnedSkillSource,
      runtime: harness("claude-code"),
    });
    expect(skills.agent).toBeNull();
    expect(skills.serverSkillsVia).toBe("harness-tools");
    expect(skills.delivered.map((ref) => ref.name)).toEqual([
      "release-notes",
      "summarize",
      "search",
    ]);
  });

  it("reports a name a harness's adapter refuses", async () => {
    const run = await preparedRunSkills([
      namePin("deploy"),
      namePin("Deploy_Tool"),
    ]);
    const skills = resolveTurnSkills({
      source: run.pinnedSkillSource,
      runtime: harness("codex"),
    });
    expect(skills.delivered.map((ref) => ref.name)).toEqual(["deploy"]);
    expect(reasons(skills)).toEqual([["Deploy_Tool", "invalid-skill-name"]]);
  });

  it("serves a live set to MCPJam's agent, with the connected servers' skills", () => {
    const skills = resolveTurnSkills({
      source: { kind: "live", projectSkills: [DEPLOY] },
      runtime: AGENT,
    });
    expect(skills.agent).toEqual({ kind: "live" });
    expect(skills.set.standaloneSkills.map((skill) => skill.ref)).toEqual([
      "deploy",
    ]);
    expect(refs(skills)).toEqual(["deploy"]);
  });

  it("hands a swarm session's harness nothing from a live set, which its box fetches itself", () => {
    // An older target's live skills are for MCPJam's agent alone. A preview's
    // live pool does reach a harness box (`turn-skill-sources.test.ts`).
    const { skills, skillsAtTurn } = sessionTurnSkills({
      liveSkills: [DEPLOY],
      harness: "claude-code",
      requireToolApproval: false,
    });
    expect(skills).toMatchObject({
      agent: null,
      delivered: [],
      excluded: [],
      serverSkillsVia: "none",
    });
    expect(skillsAtTurn).toBeUndefined();
  });

  it("reports every skill on a harness that takes none", async () => {
    // A harness id this Inspector doesn't know, from a newer one's config.
    const run = await preparedRunSkills();
    const skills = resolveTurnSkills({
      source: run.pinnedSkillSource,
      runtime: harness("not-a-harness"),
    });
    expect(skills.delivered).toEqual([]);
    expect(skills.serverSkillsVia).toBe("none");
    expect(skills.excluded.map(({ reason }) => reason)).toEqual([
      "unsupported-harness",
      "unsupported-harness",
      "unsupported-harness",
    ]);
  });
});

describe("toSkillsAtTurn", () => {
  it("records each delivered pin's metadata row and nothing else", async () => {
    const capture = serverPin();
    const run = await preparedRunSkills([authoredPin(), capture]);
    const rows = toSkillsAtTurn(
      resolveTurnSkills({ source: run.pinnedSkillSource, runtime: AGENT }),
    );
    expect(rows).toEqual([
      {
        skillId: "sk_release_notes",
        projectSkillVersionId: "skv_release_notes_3",
        projectSkillVersionNumber: 3,
        versionPinned: false,
        name: "release-notes",
        description: "Write release notes from merged changes.",
        contentHash: "hash-release-notes",
        aggregateHash: "agg-release-notes",
        sharing: "project",
        channels: ["environment"],
      },
      {
        serverSkillId: "ss_docs_search",
        serverSkillVersionId: "ssv_docs_search_2",
        serverId: "srv_docs",
        serverLabel: "Docs",
        skillUri: "skill://docs/search",
        serverSkillVersionNumber: 2,
        serverSkillCapturedAt: 1_700_000_000_000,
        name: "search",
        description: "Search the docs server.",
        contentHash: capture.contentHash,
        modelRef: "docs/search",
        sharing: "project",
        channels: ["mcp-server"],
      },
    ]);
  });

  it("records only what the engine was handed", async () => {
    const run = await preparedRunSkills([
      namePin("deploy"),
      namePin("Deploy_Tool"),
    ]);
    const rows = toSkillsAtTurn(
      resolveTurnSkills({
        source: run.pinnedSkillSource,
        runtime: harness("codex"),
      }),
    );
    expect(rows.map((row) => row.name)).toEqual(["deploy"]);
  });

  it("leaves out a pin an older backend sent without its sharing", async () => {
    const run = await preparedRunSkills([
      namePin("deploy", { sharing: undefined }),
      namePin("triage"),
    ]);
    const rows = toSkillsAtTurn(
      resolveTurnSkills({ source: run.pinnedSkillSource, runtime: AGENT }),
    );
    expect(rows.map((row) => row.name)).toEqual(["triage"]);
  });
});

describe("turnRuntime", () => {
  it("runs a client's agent loop, else its harness, else MCPJam's agent", () => {
    expect(turnRuntime({ agentLoop: "codex", harness: "claude-code" })).toEqual(
      harness("codex"),
    );
    expect(turnRuntime({ harness: "claude-code" })).toEqual(
      harness("claude-code"),
    );
    expect(turnRuntime({})).toEqual(AGENT);
    expect(turnRuntime(undefined)).toEqual(AGENT);
  });
});

describe("turnSkillsFromLegacySource", () => {
  const set = LIVE_SET;

  it("gives a turn that says none no plan", () => {
    expect(turnSkillsFromLegacySource({ kind: "none" })).toBeUndefined();
  });

  it("keeps a live turn without skills of its own on the connected servers' skills", () => {
    const skills = turnSkillsFromLegacySource(undefined);
    expect(skills?.agent).toEqual({ kind: "live" });
    expect(skills?.delivered).toEqual([]);
  });

  it("tells an environment's set from a live one", () => {
    expect(
      turnSkillsFromLegacySource({ kind: "resolved", capabilities: set })
        ?.agent,
    ).toEqual({ kind: "environment" });
    const live = turnSkillsFromLegacySource({
      kind: "resolved",
      capabilities: set,
      composeLiveServerSkills: true,
    });
    expect(live?.agent).toEqual({ kind: "live" });
    expect(live && refs(live)).toEqual(["deploy"]);
  });
});

describe("planWithLiveServerSkills", () => {
  const REFUNDS = "acme-billing/refunds";
  const livePlan = (modelContextTokens?: number) => {
    const plan = turnSkillsFromLegacySource(
      {
        kind: "resolved",
        capabilities: LIVE_SET,
        composeLiveServerSkills: true,
      },
      modelContextTokens,
    );
    if (!plan) throw new Error("A live source always has a plan.");
    return plan;
  };
  const listed = async (options: ServerSkillWireOptions = {}) => {
    const live = await listLiveServerSkills(
      await makeServerSkillWire(options),
      [{ serverId: "srv1", serverLabel: "Acme Billing" }],
    );
    if (!live) throw new Error("The server declares the extension.");
    return live;
  };

  it("delivers a connected server's skills after the plan's own", async () => {
    const plan = livePlan();
    const joined = planWithLiveServerSkills(plan, await listed());
    expect(joined.delivered).toEqual([
      expect.objectContaining({ ref: "deploy" }),
      { skillId: SKILL_URI, ref: REFUNDS, name: "refunds" },
    ]);
    expect(joined.set.liveServerSkills?.skills).toHaveLength(1);
    // The plan stays as planned: `skillsAtTurn` is recorded from it.
    expect(refs(plan)).toEqual(["deploy"]);
    expect(plan.set.liveServerSkills).toBeUndefined();
  });

  it("marks a skill the prompt's skill list leaves out, as the plan marks its own", async () => {
    // A model this small has room for one line, and the set's own skill has
    // first claim on it.
    const joined = planWithLiveServerSkills(
      livePlan(1_000),
      await listed(),
      1_000,
    );
    expect(joined.delivered).toEqual([
      expect.objectContaining({ ref: "deploy" }),
      expect.objectContaining({ ref: REFUNDS, omittedFromCatalog: true }),
    ]);
    expect(joined.delivered[0]?.omittedFromCatalog).toBeUndefined();
  });

  it("does not deliver a skill MCPJam lists but declines to load", async () => {
    const joined = planWithLiveServerSkills(
      livePlan(),
      await listed({ noResources: true }),
    );
    expect(refs(joined)).toEqual(["deploy"]);
    // It stays in the set, so the prompt still lists it, marked unverifiable.
    expect(
      joined.set.liveServerSkills?.skills.map((skill) => skill.ref),
    ).toEqual([REFUNDS]);
  });
});
