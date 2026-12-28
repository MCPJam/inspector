/**
 * Fixtures and engine probes for the skill-delivery matrix
 * (`services/environments/__tests__/skill-delivery-matrix.test.ts`), the
 * turn-skills tests and the swarm session tests.
 *
 * The fixtures go through the real preparation code; the probes read what an
 * engine is handed through the code each engine runs, never through
 * `resolveTurnSkills` itself.
 */
import { createHash } from "node:crypto";
import { computeSkillVersionHash, sha256HexOfText } from "@mcpjam/sdk";
import type { PinnedSkillArtifact } from "../../../shared/skill-types.js";
import type { PluginRuntimeAttribution } from "../../services/environments/plugin-attribution.js";
import type { ResolvedEnvironmentRuntime } from "../../services/environments/runtime.js";
import { buildPinnedSkillSource } from "../../services/evals/pinned-skill-source.js";
import {
  pinnedSkillMeta,
  type RunPinnedPluginVersion,
  type RunPinnedSkill,
} from "../../services/evals/run-plugin-snapshot.js";
import {
  resolveTurnSkills,
  type TurnSkills,
} from "../../services/environments/turn-skills.js";
import {
  buildLiveEffectiveCapabilities,
  type RuntimeStandaloneSkill,
} from "../../services/environments/effective-capabilities.js";
import {
  buildTargetSkillSource,
  type FetchedTargetSkill,
} from "../../services/sessionSimulation/session-skills.js";
import { prepareChatV2 } from "../../utils/chat-v2-orchestration.js";
import {
  planBoxSkills,
  writeBoxSkills,
} from "../../utils/harness/box-skills-writer.js";
import {
  harnessServerSkills,
  withServedSkills,
} from "../../utils/harness/harness-server-skills.js";
import { getHarnessAdapter } from "../../utils/harness/registry.js";
import { harnessTurnSkillsFromPlan } from "../../utils/harness/skill-delivery.js";
import { BOX_HOME, fakeSkillBox, type FakeSkillBox } from "./fake-skill-box.js";

/** A supporting file as a run snapshot serves it, readable without a network. */
function dataUrl(text: string, mimeType: string): string {
  return `data:${mimeType};base64,${Buffer.from(text).toString("base64")}`;
}

export const EVAL_PLUGIN_VERSIONS: RunPinnedPluginVersion[] = [
  {
    pluginId: "plg_acme",
    pluginVersionId: "plv_acme_1",
    name: "acme",
    bundleHash: "bundle0001",
  },
];

/** An authored Library skill with one supporting file. */
export function authoredPin(
  overrides: Partial<RunPinnedSkill> = {},
): RunPinnedSkill {
  return {
    skillId: "sk_release_notes",
    projectSkillVersionId: "skv_release_notes_3",
    projectSkillVersionNumber: 3,
    versionPinned: false,
    name: "release-notes",
    description: "Write release notes from merged changes.",
    content: "# Release notes\n\nRun scripts/check.sh first.",
    contentHash: "hash-release-notes",
    aggregateHash: "agg-release-notes",
    sharing: "project",
    channels: ["environment"],
    files: [
      {
        path: "scripts/check.sh",
        contentHash: "hash-check",
        size: 23,
        url: dataUrl("#!/bin/sh\necho checked\n", "text/x-shellscript"),
      },
    ],
    ...overrides,
  };
}

/** A plugin's skill, addressed `<plugin>/<skill>`. */
export function pluginPin(
  overrides: Partial<RunPinnedSkill> = {},
): RunPinnedSkill {
  return {
    skillId: "sk_acme_summarize",
    name: "summarize",
    description: "Summarize a document the acme way.",
    content: "# Summarize",
    contentHash: "hash-summarize",
    modelRef: "acme/summarize",
    sharing: "project",
    channels: ["plugin"],
    ...overrides,
  };
}

/** A skill captured from a connected MCP server. */
export function serverPin(
  overrides: Partial<RunPinnedSkill> = {},
): RunPinnedSkill {
  const name = overrides.name ?? "search";
  const description = overrides.description ?? "Search the docs server.";
  const content = overrides.content ?? "# Search";
  return {
    serverSkillId: "ss_docs_search",
    serverSkillVersionId: "ssv_docs_search_2",
    serverId: "srv_docs",
    serverLabel: "Docs",
    skillUri: "skill://docs/search",
    serverSkillVersionNumber: 2,
    serverSkillCapturedAt: 1_700_000_000_000,
    name,
    description,
    content,
    contentHash: createHash("sha256")
      .update(JSON.stringify({ schemaVersion: 1, name, description, content }))
      .digest("hex"),
    modelRef: "docs/search",
    sharing: "project",
    channels: ["mcp-server"],
    ...overrides,
  };
}

export const SERVER_SKILL_FILE = { path: "docs/guide.md", content: "# Guide" };

export async function serverPinWithFile(): Promise<RunPinnedSkill> {
  const pin = serverPin();
  const { name, description, content } = pin;
  const { path, content: fileContent } = SERVER_SKILL_FILE;
  const fileHash = await sha256HexOfText(fileContent);
  const skillUri = "skill://docs/search/SKILL.md";
  const markdownHash = await sha256HexOfText(
    `---\nname: ${name}\ndescription: ${description}\n---\n${content}`,
  );
  return {
    ...pin,
    skillUri,
    aggregateHash: await computeSkillVersionHash({
      skillUri,
      frontmatter: { name, description },
      resources: [
        { uri: skillUri, digest: `sha256:${markdownHash}` },
        { uri: `skill://docs/search/${path}`, digest: `sha256:${fileHash}` },
      ],
      contentSha256: await sha256HexOfText(content),
    }),
    files: [
      {
        path,
        contentHash: fileHash,
        size: Buffer.byteLength(fileContent),
        url: dataUrl(fileContent, "text/markdown"),
      },
    ],
  };
}

/** A bare-name pin, as every eval run before plugins froze its skills. */
export function namePin(
  name: string,
  overrides: Partial<RunPinnedSkill> = {},
): RunPinnedSkill {
  return {
    skillId: `sk_${name}`,
    name,
    description: `The ${name} skill.`,
    content: `# ${name}`,
    contentHash: `hash-${name}`,
    sharing: "project",
    channels: ["environment"],
    ...overrides,
  };
}

/** The eval fixture: an authored skill with a file, a plugin skill and a
 *  captured server skill. Personal and machine skills never reach a run's
 *  pins, so the eval surface has none. */
export function evalRunPins(): RunPinnedSkill[] {
  return [authoredPin(), pluginPin(), serverPin()];
}

/** A run's frozen skills, prepared by the code run preparation uses. */
export function preparedRunSkills(pins: RunPinnedSkill[] = evalRunPins()) {
  return buildPinnedSkillSource({
    pins,
    pluginVersions: EVAL_PLUGIN_VERSIONS,
    pluginServers: [],
    effectiveServerIds: ["srv_docs"],
    serverNames: ["Docs"],
  });
}

/**
 * A swarm target's pins of the same skills: each row as the swarm's snapshot
 * holds it, and the body the swarm runner fetches for it, which carries no
 * files (the fetch serves them as links neither engine reads).
 */
export function swarmTargetSkills(
  pins: RunPinnedSkill[] = evalRunPins(),
): FetchedTargetSkill[] {
  return pins.map(
    ({ content, files: _files, extraFrontmatter: _extra, ...row }) => ({
      row,
      copy: {
        name: row.name,
        description: row.description,
        content,
        contentHash: row.contentHash,
      },
    }),
  );
}

/** A swarm target's frozen skills, prepared by the code a swarm target uses. */
export function preparedTargetSkills(pins?: RunPinnedSkill[]) {
  return buildTargetSkillSource({
    skills: swarmTargetSkills(pins),
    pluginVersions: EVAL_PLUGIN_VERSIONS,
    serverIds: ["srv_docs"],
  });
}

const SKILL_TOOLS = ["loadSkill", "listSkillFiles", "readSkillFile"];

interface AgentProbeOptions {
  modelContextTokens?: number;
  harness?: string;
}

/** The turn `prepareChatV2` builds for a plan, with no servers connected. */
function prepareAgentTurn(
  skills: TurnSkills,
  { modelContextTokens, harness }: AgentProbeOptions,
) {
  return prepareChatV2({
    mcpClientManager: {
      getToolsForAiSdk: async () => ({}),
      listTools: async () => ({ tools: [] }),
      getSkillsSupport: () => ({
        declared: false,
        advertised: false,
        directoryRead: false,
        active: false,
      }),
    } as never,
    selectedServers: [],
    modelDefinition: {
      id: "gpt-4.1",
      provider: "openai",
      ...(modelContextTokens !== undefined
        ? { contextLength: modelContextTokens }
        : {}),
    } as never,
    systemPrompt: "Base prompt.",
    ...(harness ? { harness: harness as never } : {}),
    skills,
  });
}

/**
 * What MCPJam's agent is handed for a plan, read off the turn `prepareChatV2`
 * builds: the skill refs its prompt lists and the skill tools it gets. With
 * `harness`, MCPJam's side of a harness turn.
 */
export async function agentReceives(
  skills: TurnSkills,
  options: AgentProbeOptions = {},
): Promise<{ listed: string[]; tools: string[] }> {
  const prepared = await prepareAgentTurn(skills, options);
  const section =
    prepared.enhancedSystemPrompt.split("## Skills")[1]?.split("\n## ")[0] ??
    "";
  return {
    listed: [...section.matchAll(/^- \*\*(.+?)\*\*/gm)].map(
      (match) => match[1]!,
    ),
    tools: Object.keys(prepared.allTools).filter((name) =>
      SKILL_TOOLS.includes(name),
    ),
  };
}

/**
 * What MCPJam's agent gets back when its model asks `loadSkill` for `ref` on
 * the turn `prepareChatV2` builds for a plan: the skill's text, or the tool's
 * error.
 */
export async function agentLoads(
  skills: TurnSkills,
  ref: string,
  options: AgentProbeOptions = {},
): Promise<string> {
  const { allTools } = await prepareAgentTurn(skills, options);
  const output = await allTools.loadSkill?.execute?.(
    { name: ref },
    { toolCallId: "probe", messages: [], context: {} },
  );
  if (typeof output !== "string") {
    throw new Error(`The agent's loadSkill returned no text for ${ref}.`);
  }
  return output;
}

/**
 * A frozen run's skills as the plan a harness runs, from copies written by
 * hand: for a test of what a box receives that needs no run preparation.
 */
export function frozenPlan(
  harnessId: string,
  artifacts: PinnedSkillArtifact[],
): TurnSkills {
  return resolveTurnSkills({
    source: {
      kind: "pins",
      pins: artifacts.map(
        ({ skillId, name, description, content, contentHash }) => ({
          ...(skillId ? { skillId } : {}),
          name,
          description,
          content,
          contentHash,
        }),
      ),
      set: buildLiveEffectiveCapabilities({}),
      harnessSkills: artifacts,
    },
    runtime: { kind: "harness", harnessId },
  });
}

/**
 * One harness turn's box write, as `runHarnessTurn` makes it: the turn's
 * skills read from its plan, planned by the runtime's rules (none on a
 * runtime that takes none), written to `box` by the box writer, and reported
 * with the server skills the turn's tools served.
 */
export async function writeTurnToBox(
  harnessId: string,
  plan: TurnSkills,
  box: FakeSkillBox,
) {
  const adapter = getHarnessAdapter(harnessId);
  const turn = harnessTurnSkillsFromPlan(plan, harnessId);
  const boxPlan = planBoxSkills(
    adapter.skills,
    adapter.supportsSkills ? (turn.skills ?? []) : [],
  );
  const written = await writeBoxSkills({
    session: box.session,
    descriptor: adapter.skills,
    home: BOX_HOME,
    plan: boxPlan,
    readFiles: turn.readFiles,
  });
  return withServedSkills(
    written,
    await turnServerSkills(harnessId, plan, turn.live),
  );
}

/** A connection to no server: a turn whose servers serve no skills. */
const NO_SERVERS = {
  getSkillsSupport: () => ({
    declared: false,
    advertised: false,
    directoryRead: false,
    active: false,
  }),
} as never;

/**
 * A hosted harness turn's server skills, built as `runHarnessTurn` builds them
 * from its plan, with no server connected; none on a runtime that takes them
 * no other way.
 */
function turnServerSkills(harnessId: string, plan: TurnSkills, live: boolean) {
  return harnessServerSkills(getHarnessAdapter(harnessId), {
    live,
    capturedServerSkills: plan.set.serverSkills,
    manager: NO_SERVERS,
    serverIds: [],
    messages: [],
  });
}

/** The refs a harness turn's prompt lists for its MCPJam skill tools. */
export async function harnessToolsServe(
  harnessId: string,
  plan: TurnSkills,
): Promise<string[]> {
  const served = await turnServerSkills(
    harnessId,
    plan,
    harnessTurnSkillsFromPlan(plan, harnessId).live,
  );
  return [...(served?.promptSection ?? "").matchAll(/^- \*\*(.+?)\*\*/gm)].map(
    (match) => match[1]!,
  );
}

/**
 * A harness turn's box: what the writer reports and every skill folder the
 * runtime then finds in the folders it reads. The box first ran Claude Code
 * and Codex turns with a skill of their own, so a folder another runtime left
 * behind shows up here unless the writer cleared it.
 */
export async function boxReceives(harnessId: string, plan: TurnSkills) {
  const box = fakeSkillBox();
  const leftBehind: PinnedSkillArtifact = {
    skillId: "sk_left_behind",
    name: "left-behind",
    description: "A skill an earlier turn delivered.",
    content: "# Left behind",
    contentHash: "hash-left-behind",
  };
  for (const runtime of ["claude-code", "codex"]) {
    await writeTurnToBox(runtime, frozenPlan(runtime, [leftBehind]), box);
  }
  const written = await writeTurnToBox(harnessId, plan, box);
  const { readFolders } = getHarnessAdapter(harnessId).skills;
  return {
    written,
    folders: readFolders.flatMap((folder) =>
      box.skillFolders(`${BOX_HOME}/${folder}`),
    ),
  };
}

/**
 * The eval fixture's environment as `resolveEnvironmentForRuntime` returns it,
 * before a run freezes it into {@link evalRunPins}, with the plugin origins
 * `fetchPluginRuntimeAttribution` reads for it.
 */
export function evalEnvironment(): {
  spec: ResolvedEnvironmentRuntime;
  attribution: PluginRuntimeAttribution;
} {
  const server = serverPin();
  const skills = [authoredPin(), pluginPin()].map((pin) => ({
    skillId: pin.skillId ?? pin.name,
    name: pin.name,
    description: pin.description,
    content: pin.content,
    aggregateHash: pin.aggregateHash ?? pin.contentHash,
    channels: pin.channels ?? [],
    provenance: pinnedSkillMeta(pin),
    files: (pin.files ?? []).map(({ path, size, url }) => ({
      path,
      size,
      url,
    })),
  }));
  const acme = EVAL_PLUGIN_VERSIONS[0]!;
  return {
    spec: {
      environmentRef: { environmentId: "env_eval", name: "Eval", revision: 1 },
      host: { hostId: "host_eval", runtimeConfig: {} },
      servers: {
        effectiveServerIds: ["srv_docs"],
        connectable: [
          { serverId: "srv_docs", name: "Docs", source: "host_or_group" },
        ],
      },
      skills,
      serverSkills: [
        {
          serverSkillId: "ss_docs_search",
          versionId: "ssv_docs_search_2",
          serverId: "srv_docs",
          serverSlug: "docs",
          serverLabel: "Docs",
          ref: "docs/search",
          skillUri: "skill://docs/search",
          name: server.name,
          description: server.description,
          content: server.content,
          contentSha256: createHash("sha256").update(server.content).digest("hex"),
          versionHash: server.contentHash,
          versionNumber: 2,
          capturedAt: 1_700_000_000_000,
          provenance: pinnedSkillMeta(server),
          files: [],
        },
      ],
      pluginVersions: EVAL_PLUGIN_VERSIONS,
    },
    attribution: {
      serverOrigins: new Map(),
      skillOrigins: new Map([
        [
          "sk_acme_summarize",
          {
            modelRef: "acme/summarize",
            plugin: { ...acme, bundleHash: acme.bundleHash ?? null },
          },
        ],
      ]),
      unattributedVersionIds: [],
    },
  };
}

/** A skill only its author sees, in the caller's own pool. */
export function personalSkill(): RuntimeStandaloneSkill {
  return {
    skillId: "sk_my_notes",
    ref: "my-notes",
    name: "my-notes",
    description: "My own notes.",
    content: "# My notes",
    aggregateHash: "agg-my-notes",
    files: [],
    channels: [],
  };
}

/**
 * The eval fixture's environment as the hidden environment of a Playground
 * client whose selection is all visible: the backend's scope adds the
 * caller's visible skills after the row's own (`skillScope: 'visible'`), a
 * personal one included.
 */
export function visibleScopeEnvironment(): ReturnType<typeof evalEnvironment> {
  const { spec, attribution } = evalEnvironment();
  const mine = personalSkill();
  return {
    spec: {
      ...spec,
      environmentOrigin: "adhoc",
      skills: [
        ...(spec.skills ?? []),
        {
          skillId: mine.skillId,
          name: mine.name,
          description: mine.description,
          content: "# My notes",
          aggregateHash: mine.aggregateHash,
          channels: ["host"],
          provenance: {
            skillId: mine.skillId,
            name: mine.name,
            sharing: "user",
            channels: ["host"],
            projectSkillVersionNumber: 4,
          },
          files: [],
        },
      ],
    },
    attribution,
  };
}
