/**
 * The skill a skill-tool call (`loadSkill`, `listSkillFiles`, `readSkillFile`)
 * addressed, recorded on its trace span as `skill`. The export writes it as
 * `gen_ai.skill.*`, and the serving server as `mcpjam.server_id`.
 *
 * Not part of `evalTraceSpanZ`, and no component reads it: the eval trace
 * viewer and live snapshots keep a span's unknown keys, so `skill` reaches
 * client memory, but only views that print stored spans (the Raw tab) show
 * it. Showing it on a screen needs a UI document first.
 */

export type ToolSkill = {
  /** The skill's SKILL.md name. */
  name?: string;
  /** An MCP-served skill's URI, without user info, query or fragment. */
  uri?: string;
  /** For an MCP-served skill, the id MCP tool spans carry for its server. */
  serverId?: string;
  /** `readSkillFile`'s `path`, as the model passed it. */
  resource?: string;
};

export type ToolSkillSpanField = { skill?: ToolSkill };

const URI_SHAPED = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/** A URI with its user info, query and fragment removed; none if it does not parse. */
export function scrubSkillUri(uri: string): string | undefined {
  if (!URL.canParse(uri)) return undefined;
  const url = new URL(uri);
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return url.href;
}

/**
 * The `skill` a tool's span carries for one call, from the tool's own
 * `_skillForInput`. Empty when the tool has none, or when the call names no
 * skill (neither a name nor a URI is left). The backend caps lengths and drops
 * a value it cannot keep whole.
 */
export function toolSkillSpanField(
  tool: unknown,
  input: unknown,
): ToolSkillSpanField {
  const skillForInput = (tool as { _skillForInput?: unknown } | null)
    ?._skillForInput;
  if (typeof skillForInput !== "function") return {};
  const raw: unknown = skillForInput(input);
  if (!raw || typeof raw !== "object") return {};
  const text = (key: keyof ToolSkill): string | undefined => {
    const value = (raw as Record<string, unknown>)[key];
    return typeof value === "string" && value !== "" ? value : undefined;
  };
  const rawUri = text("uri");
  const rawPath = text("resource");
  const uri = rawUri === undefined ? undefined : scrubSkillUri(rawUri);
  // The live file list hands the model full URIs, so a path is often one.
  const resource =
    rawPath !== undefined && URI_SHAPED.test(rawPath)
      ? scrubSkillUri(rawPath)
      : rawPath;
  const name = text("name");
  const serverId = text("serverId");
  if (name === undefined && uri === undefined) return {};
  return {
    skill: {
      ...(name !== undefined ? { name } : {}),
      ...(uri !== undefined ? { uri } : {}),
      ...(serverId !== undefined ? { serverId } : {}),
      ...(resource !== undefined ? { resource } : {}),
    },
  };
}
