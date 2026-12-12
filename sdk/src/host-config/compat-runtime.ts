/**
 * OpenAI Apps compat resolution from a hostConfig (+ optional override).
 *
 * Pure — no Convex / Node / ai-sdk imports. The eval runner uses this to
 * decide whether to inject the OpenAI Apps compat shim into widget HTML
 * snapshots for hosts that emulate ChatGPT-style apps.
 *
 * Resolution order (first match wins):
 *   1. Explicit override on `hostConfigOverride.{mcpProfile|mcp}.apps.compatRuntime.openaiApps`
 *   2. Host-style preset from `hostConfigOverride.{hostStyle|style}`
 *   3. Explicit base on `hostConfig.{mcpProfile|mcp}.apps.compatRuntime.openaiApps`
 *   4. Host-style preset from `hostConfig.{hostStyle|style}` (defaults to `false`)
 *
 * Both canonical (`hostStyle`/`mcpProfile`) and public (`style`/`mcp`)
 * shapes are accepted because callers span: inspector eval runners
 * (canonical, via Convex) and SDK `HostRunner` / `HostRuntime` (public,
 * via `Host.toJSON()`).
 *
 * Style presets:
 *   - "chatgpt" and its desktop, mobile and work variants | "copilot" | "mcpjam" → true
 *   - "claude" | "claude-desktop" | the Claude Code app styles | "cursor" |
 *     "codex" | "codex-cli" | "goose" → false
 *   - anything else → undefined (falls through; ultimate default is false)
 */

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readHostStyle(value: unknown): unknown {
  if (!isRecord(value)) return undefined;
  return value.hostStyle ?? value.style;
}

function readMcpProfileOrMcp(
  value: unknown
): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  if (isRecord(value.mcpProfile)) return value.mcpProfile;
  if (isRecord(value.mcp)) return value.mcp;
  return undefined;
}

export function readOpenAiCompatOverride(value: unknown): boolean | undefined {
  const profile = readMcpProfileOrMcp(value);
  const apps = isRecord(profile?.apps) ? profile.apps : undefined;
  const compatRuntime = isRecord(apps?.compatRuntime)
    ? apps.compatRuntime
    : undefined;
  return typeof compatRuntime?.openaiApps === "boolean"
    ? compatRuntime.openaiApps
    : undefined;
}

/**
 * OpenAI Apps compat preset per host style — the data behind
 * `compatPresetForHostStyle`. Exported as a record so the host-compat catalog
 * (`host-compat/catalog.ts`) can ship the same facts as data (backend catalog
 * publishes override these at runtime; this record is the bundled fallback).
 */
export const OPENAI_COMPAT_PRESET_BY_STYLE: Readonly<Record<string, boolean>> =
  Object.freeze({
    chatgpt: true,
    "chatgpt-desktop": true,
    "chatgpt-ios": true,
    "chatgpt-android": true,
    "chatgpt-work": true,
    "chatgpt-work-desktop": true,
    copilot: true,
    mcpjam: true,
    claude: false,
    "claude-desktop": false,
    "claude-code-desktop": false,
    "claude-code-web": false,
    "claude-ios": false,
    "claude-android": false,
    cursor: false,
    codex: false,
    "codex-cli": false,
    goose: false,
    slack: false,
    vscode: false,
    notion: false,
  });

export function compatPresetForHostStyle(
  hostStyle: unknown
): boolean | undefined {
  if (typeof hostStyle !== "string") return undefined;
  // Own-property check: an unknown style colliding with an Object.prototype
  // key ("toString", "constructor", …) must read as undefined, not the
  // inherited value — resolveOpenAiCompatForHostConfig treats any non-undefined
  // preset as authoritative, so an inherited function would leak through.
  return Object.hasOwn(OPENAI_COMPAT_PRESET_BY_STYLE, hostStyle)
    ? OPENAI_COMPAT_PRESET_BY_STYLE[hostStyle]
    : undefined;
}

/**
 * Per-method `window.openai.*` surface a host declares, if any.
 *
 * Sibling of {@link readOpenAiCompatOverride}: that one answers "inject the
 * shim at all", this one answers "which methods does it expose". Same key set
 * as `OpenAiAppsCapabilities`; the canonicalizer has already rejected unknown
 * keys and bad types, so this only has to find the record.
 */
export function readOpenAiAppsOverrides(
  value: unknown
): Record<string, unknown> | undefined {
  const profile = readMcpProfileOrMcp(value);
  const apps = isRecord(profile?.apps) ? profile.apps : undefined;
  const compatRuntime = isRecord(apps?.compatRuntime)
    ? apps.compatRuntime
    : undefined;
  return isRecord(compatRuntime?.openaiAppsOverrides)
    ? compatRuntime.openaiAppsOverrides
    : undefined;
}

/**
 * Resolve the per-method capability surface for a host.
 *
 * `openaiAppsOverrides` is sparse — an absent key means "use the runtime's
 * default", which is the full ChatGPT surface. Only turn-OFFs are written, so
 * a shallow merge of base then override is the whole resolution.
 *
 * Returns `undefined` when neither side declares anything. That is not the
 * same as `{}`: the injector omits the field entirely for `undefined`, keeping
 * the serialized runtime config byte-identical for every host that declares no
 * overrides. Hosts that do declare them (ChatGPT, Copilot) are the only
 * snapshots that change.
 */
export function resolveOpenAiCompatCapabilitiesForHostConfig(
  hostConfig: unknown,
  hostConfigOverride?: Record<string, unknown>
): Record<string, unknown> | undefined {
  const base = readOpenAiAppsOverrides(hostConfig);
  const override = readOpenAiAppsOverrides(hostConfigOverride);
  if (base === undefined && override === undefined) return undefined;
  return { ...(base ?? {}), ...(override ?? {}) };
}

export function resolveOpenAiCompatForHostConfig(
  hostConfig: unknown,
  hostConfigOverride?: Record<string, unknown>
): boolean {
  const explicitOverride = readOpenAiCompatOverride(hostConfigOverride);
  if (explicitOverride !== undefined) return explicitOverride;

  const overridePreset = compatPresetForHostStyle(
    readHostStyle(hostConfigOverride)
  );
  if (overridePreset !== undefined) return overridePreset;

  const explicitBase = readOpenAiCompatOverride(hostConfig);
  if (explicitBase !== undefined) return explicitBase;

  return compatPresetForHostStyle(readHostStyle(hostConfig)) ?? false;
}
