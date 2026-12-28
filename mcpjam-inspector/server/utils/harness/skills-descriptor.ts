/**
 * What each harness runtime does with skills on its box. The box writer
 * (`box-skills-writer.ts`) and the turn plan read these and nothing else about
 * a runtime, so taking skills on a new runtime is an entry here plus its
 * `supportsSkills` switch.
 *
 * Folders are relative to the box's home: `/home/user` on an E2B box, the
 * session's own home on a local runtime. Runtimes also read skill folders in
 * their working directory and its parents, where MCPJam writes none.
 *
 * Claude Code and Codex are checked against their installed adapters
 * (`codex-skill-parity.test.ts`). OpenCode, Cursor and Copilot CLI come from
 * their pinned binaries and SDKs, read without a live run.
 */
import type { RunnableHarness } from "@mcpjam/sdk/host-config/internal";
import { isValidSkillName } from "../../../shared/skill-types.js";
import {
  COPILOT_BUILTIN_SKILLS,
  COPILOT_SKILLS_FOLDER,
} from "./copilot-cli/bridge/session-skills.js";

export interface HarnessSkillsDescriptor {
  /**
   * Where the adapter writes its `skills` param. The writer writes the same
   * payload there first, with the adapter's options, so the adapter's own
   * write changes nothing and keeps what the writer added around it.
   */
  writeFolder: string;
  /** The adapter's `writeSkills` option: whether SKILL.md ends in a newline. */
  trailingNewline: boolean;
  /**
   * Every home folder the runtime reads skills from. A box may run another
   * runtime next, so the writer leaves no MCPJam skill folder in any of them
   * but the ones the turn delivers.
   */
  readFolders: readonly string[];
  /** Whether the runtime takes a name. An adapter throws on one it rejects,
   *  failing the whole turn, so the writer leaves that skill off instead. */
  acceptsName(name: string): boolean;
  frontmatter: {
    descriptionMaxLength: number;
    /** The runtime skips a skill whose frontmatter isn't strict YAML. The
     *  writer's always is, and its tests hold these runtimes to that. */
    strictYaml: boolean;
    /** A `metadata.surfaces` list must name this, or the runtime drops the
     *  skill; a skill without the key loads everywhere. */
    surface?: string;
  };
  /** `bridge-opt-in`: MCPJam's bridge must switch skills on and point the
   *  runtime at the folder before its headless mode loads them. */
  headlessLoading: "native" | "bridge-opt-in";
  /**
   * `harness-tools`: MCPJam's skill tools serve them over the harness tools
   * channel (`harness-server-skills.ts`), from the turn's set with the
   * connected servers' skills added (`listLiveServerSkills`, then
   * `withLiveServerSkills`), and the runtime's commands go to MCPJam's gate
   * while one is in use (`server-skill-command-gate.ts`). Nothing from a
   * server lands on the box.
   * `box-files`: a frozen run copies each captured MCP-server skill to the box
   * as a plain skill folder, and a live turn leaves them off. A runtime stays
   * here until the gate is checked against its permission requests.
   */
  serverSkills: "box-files" | "harness-tools";
}

/** The Agent Skills limit; every runtime here loads descriptions this long. */
const DESCRIPTION_MAX_LENGTH = 1024;

const CURSOR_HOME =
  ".ai-sdk-harness/.harness-bootstrap/cursor/implementation/home";

const COPILOT_BUILTIN_SKILL_NAMES = new Set<string>(COPILOT_BUILTIN_SKILLS);

/** A website has no box and no skill folder: it takes no skills by any name. */
const WEB_CLIENT_SKILLS: HarnessSkillsDescriptor = {
  writeFolder: "",
  trailingNewline: false,
  readFolders: [],
  acceptsName: () => false,
  frontmatter: { descriptionMaxLength: DESCRIPTION_MAX_LENGTH, strictYaml: true },
  headlessLoading: "native",
  serverSkills: "box-files",
};

export const HARNESS_SKILLS: Record<RunnableHarness, HarnessSkillsDescriptor> = {
  // Reads `~/.claude/skills` and `.claude/skills` up to the repository root,
  // stopping below the home. Acts on `allowed-tools`, which is never written.
  "claude-code": {
    writeFolder: ".claude/skills",
    trailingNewline: true,
    readFolders: [".claude/skills"],
    acceptsName: isValidSkillName,
    frontmatter: {
      descriptionMaxLength: DESCRIPTION_MAX_LENGTH,
      strictYaml: false,
    },
    headlessLoading: "native",
    // Its bridge asks before `Bash` and `Monitor` in the gate's mode.
    serverSkills: "harness-tools",
  },
  // Also reads `.agents/skills` up to the repository root, `/etc/codex/skills`
  // and its bundled skills.
  codex: {
    writeFolder: ".agents/skills",
    trailingNewline: false,
    readFolders: [".agents/skills"],
    acceptsName: isValidSkillName,
    frontmatter: {
      descriptionMaxLength: DESCRIPTION_MAX_LENGTH,
      strictYaml: false,
    },
    headlessLoading: "native",
    // `untrusted` asks before every command and file change, and the relay
    // that carries MCPJam's tools is told to ask before none of them.
    serverSkills: "harness-tools",
  },
  // The adapter writes Codex's folder, under the same adapter manifest and
  // byte for byte as Codex's adapter (`opencode-skill-parity.test.ts`).
  // MCPJam starts OpenCode with `OPENCODE_DISABLE_EXTERNAL_SKILLS=1`
  // (`opencode-adapter.ts`): it reads that folder only because the bridge
  // names it in `skills.paths`, and no `.claude` or `.agents` folder around
  // its working directory. OpenCode itself checks no name rule.
  opencode: {
    writeFolder: ".agents/skills",
    trailingNewline: false,
    readFolders: [
      ".agents/skills",
      ".config/opencode/skills",
      ".config/opencode/skill",
    ],
    acceptsName: isValidSkillName,
    frontmatter: {
      descriptionMaxLength: DESCRIPTION_MAX_LENGTH,
      strictYaml: false,
    },
    headlessLoading: "native",
    serverSkills: "harness-tools",
  },
  // A private home inside the installed recipe: Cursor reads only its folders
  // (and its working directory, with no walk-up), once, when its `agent acp`
  // process starts; a changed skill set gives the turn a fresh session. The
  // folder name is the skill's identity, and the ACP adapter throws on a
  // non-kebab name or a second skill with one name. A top-level
  // `alwaysApply: true` would make a skill an always-on rule; the writer's
  // SKILL.md has no such key (`cursor-skill-parity.test.ts`).
  cursor: {
    writeFolder: `${CURSOR_HOME}/.agents/skills`,
    trailingNewline: false,
    readFolders: [
      ".agents/skills",
      ".cursor/skills",
      ".claude/skills",
      ".codex/skills",
      ".grok/skills",
      ".cursor/skills-cursor",
    ].map((folder) => `${CURSOR_HOME}/${folder}`),
    acceptsName: isValidSkillName,
    frontmatter: {
      descriptionMaxLength: DESCRIPTION_MAX_LENGTH,
      strictYaml: false,
      surface: "cli",
    },
    headlessLoading: "native",
    serverSkills: "harness-tools",
  },
  // A per-session home, and the SDK's empty mode keeps skills off until the
  // bridge sets `enableSkills` and passes this folder as a skill directory,
  // which no adapter writes (`copilot-cli/bridge/session-skills.ts`). With
  // config discovery on, Copilot would also read the `.claude`, `.agents` and
  // `.github` skill folders above its working directory; the bridge turns
  // discovery off. It hides the CLI's built-in skills by name, which would
  // hide a skill of the same name too.
  "copilot-cli": {
    writeFolder: COPILOT_SKILLS_FOLDER,
    trailingNewline: false,
    readFolders: [COPILOT_SKILLS_FOLDER],
    acceptsName: (name) =>
      isValidSkillName(name) && !COPILOT_BUILTIN_SKILL_NAMES.has(name),
    frontmatter: {
      descriptionMaxLength: DESCRIPTION_MAX_LENGTH,
      strictYaml: true,
    },
    headlessLoading: "bridge-opt-in",
    serverSkills: "harness-tools",
  },
  "claude-web": WEB_CLIENT_SKILLS,
  "chatgpt-web": WEB_CLIENT_SKILLS,
};

/**
 * Whether a runtime takes MCP-server skills through MCPJam's skill tools: it
 * must take skills at all, its descriptor must say so, and MCPJam's command
 * gate must be able to hold both its own commands and MCPJam's host tools.
 * The turn plan, the box writer and the skill tools all read this one answer,
 * so a server skill is never kept off the box without being served instead.
 */
export function takesServerSkillsAsTools(adapter: {
  supportsSkills: boolean;
  skills: HarnessSkillsDescriptor;
  supportsNativeToolApproval: boolean;
  supportsHostExecutedToolApproval: boolean;
}): boolean {
  return (
    adapter.supportsSkills &&
    adapter.skills.serverSkills === "harness-tools" &&
    adapter.supportsNativeToolApproval &&
    adapter.supportsHostExecutedToolApproval
  );
}

/**
 * The folders besides its own that a runtime's turn clears: the ones it reads
 * that some adapter writes. MCPJam's skill folders can be nowhere else.
 */
export function foldersToClear(descriptor: HarnessSkillsDescriptor): string[] {
  const written = new Set(
    Object.values(HARNESS_SKILLS).map((entry) => entry.writeFolder),
  );
  return descriptor.readFolders.filter(
    (folder) => folder !== descriptor.writeFolder && written.has(folder),
  );
}
