import {
  HOST_CONFIG_FIELDS,
  type HostComparisonSubject,
  type HostConfigFieldDef,
  type SupportLevel,
} from "@/lib/host-config-field-schema";
import type { HostListItem } from "@/hooks/useClients";
import { getSupportLevel, isSupportField } from "./support-level";
import { CANIUSE_EXTENSION_ROWS } from "./caniuse-extension-probes";
import type { HostConfigDtoV2 } from "@/lib/client-config-v2";

export const PUBLIC_CAN_I_USE_INLINE_PRESET_IDS = [
  // Ranked order for the caniuse chip row. Grouped by vendor — the Anthropic
  // siblings follow Claude, the ChatGPT phone apps and Codex follow ChatGPT —
  // with VS Code and Slackbot pinned rightmost in that order.
  //
  // FLAG_GATED_HOST_IDS controls which presets can offer a verify link.
  "preset:claude",
  "preset:claude-desktop",
  "preset:claude-ios",
  "preset:claude-android",
  "preset:claude-code",
  "preset:chatgpt",
  "preset:chatgpt-ios",
  "preset:chatgpt-android",
  "preset:codex",
  "preset:codex-cli",
  "preset:copilot",
  "preset:copilot-cli",
  "preset:cursor",
  "preset:vscode",
  "preset:slack",
] as const;

const PUBLIC_CAN_I_USE_EXCLUDED_FIELD_IDS = new Set([
  "modelId",
  "temperature",
  "systemPrompt",
  // The Playground's own pause-before-each-tool-call switch. Every template
  // carries MCPJam's default (`false`), not a probe reading, so the row would
  // mark hosts that do ask before running a tool as "Not supported".
  "requireToolApproval",
  "mcpProtocolVersion",
  "clientInfo.name",
  "connectionDefaults.requestTimeout",
  "connectionDefaults.headers",
  "uiInitialize.hostInfo",
  "sandbox.csp.mode",
  "sandbox.permissions.mode",
  "sandbox.sandboxAttrs",
  "sandbox.allowFeatures",
  // Mid-session sign-in. The preset values for these come from each vendor's
  // published docs, not from a probe, and every column on a capability page is
  // stamped "Last verified". Publishing them would claim a measurement nobody
  // has run. Remove these four once the hosts are measured; absent already
  // reads as "Not yet tested" below.
  "unauthorizedChallenge",
  "unauthorizedChallengeTrigger",
  "toolResultAuthChallenge",
  "toolResultAuthChallengeTrigger",
]);

export interface CaniuseCapability {
  slug: string;
  field: HostConfigFieldDef;
}

/**
 * A public capability page's level. `untested` lets it say "not yet measured"
 * without treating it as a failure; it is the same level the chips use.
 */
export type CaniuseSupportLevel = SupportLevel;

function toKebab(input: string): string {
  return input
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function slugForField(field: HostConfigFieldDef): string {
  // Preserve links published before the two visibility directions had labels.
  if (field.id === "respectToolVisibility") return "respect-tool-visibility";
  // Keep links stable when the two directions get new display labels.
  if (field.id === "appsCap.updateModelContext") return "mcp-apps-update-model-context";
  if (field.id === "appsCap.contextDelivery") return "mcp-apps-context-delivery";
  if (field.id === "appsCap.serverResourcesList") return "mcp-apps-widget-resource-listing";
  if (field.id.startsWith("capabilities.")) {
    return toKebab(field.id.replace(/^capabilities\./, ""));
  }
  if (field.id.startsWith("appsCap.")) {
    return `mcp-apps-${toKebab(field.label)}`;
  }
  if (field.id.startsWith("openaiShim.")) {
    return `openai-shim-${toKebab(field.label)}`;
  }
  if (field.id.startsWith("sandboxPerm.")) {
    return `sandbox-permission-${toKebab(field.label)}`;
  }
  // Labels are the raw custom-property names, so kebab-casing alone would
  // yield bare slugs like `color-text-primary` that could collide with a
  // future capability label. Namespace them.
  if (field.id.startsWith("styles.")) {
    return `style-${toKebab(field.label)}`;
  }
  return toKebab(field.label);
}

// Fields that are not support-shaped but still answer a compatibility
// question. They render as plain values (the matrix already knows how), so
// keep this list tiny — a chip says "can I use this", a value does not.
const PUBLIC_CAN_I_USE_PLAIN_FIELD_IDS = new Set([
  "supportedProtocolVersions",
  // Which build of the client the rest of the protocol rows were captured
  // from. A value, not a support claim — hence plain rather than a chip.
  "clientInfo.version",
]);

/**
 * Style variables are plain-value rows too, but there are 76 of them and they
 * arrive as a generated block, so they match by prefix rather than bloating the
 * id set above. Each shows the actual value the host sends — the point of the
 * subsection — which is why they are not support-shaped.
 */
const PUBLIC_CAN_I_USE_PLAIN_FIELD_PREFIXES = ["styles."];

export function isPublicCaniuseCapabilityField(
  field: HostConfigFieldDef,
): boolean {
  if (PUBLIC_CAN_I_USE_EXCLUDED_FIELD_IDS.has(field.id)) return false;
  if (isSupportField(field)) return true;
  if (PUBLIC_CAN_I_USE_PLAIN_FIELD_IDS.has(field.id)) return true;
  return PUBLIC_CAN_I_USE_PLAIN_FIELD_PREFIXES.some((prefix) =>
    field.id.startsWith(prefix),
  );
}

export const PUBLIC_CAN_I_USE_FIELDS: ReadonlyArray<HostConfigFieldDef> =
  HOST_CONFIG_FIELDS.filter(isPublicCaniuseCapabilityField);

/**
 * Keep the signed-in client comparison focused on the public compatibility
 * rows too. Protocol version remains temporarily because removing that setting
 * from Compare is being handled separately.
 */
export const CLIENT_COMPARE_FIELDS: ReadonlyArray<HostConfigFieldDef> =
  HOST_CONFIG_FIELDS.filter(
    (field) =>
      field.id === "mcpProtocolVersion" ||
      isPublicCaniuseCapabilityField(field),
  );

/**
 * Whether any published host actually carries a value for this field.
 *
 * A row whose every column reads "Not yet tested" answers nothing — it
 * advertises a question we have not asked yet. Fields added ahead of their
 * measurements therefore stay hidden until the first real host value lands,
 * and appear on their own the moment one does.
 *
 * Only public presets (Claude, ChatGPT, Copilot, Cursor, Slack, VS Code) reach
 * these surfaces, so "a host that is not MCPJam" holds by construction — the
 * emulator's own defaults can never light a row on their own.
 */
export function caniuseFieldHasPresetData(
  field: HostConfigFieldDef,
  subjects: Record<string, HostComparisonSubject>,
): boolean {
  return Object.values(subjects).some(
    (subject) => field.read(subject.config) !== undefined,
  );
}

/** Keep both directions of visibility and context visible before measurements arrive. */
export function publicCaniuseFieldsWithData(
  subjects: Record<string, HostComparisonSubject>,
): ReadonlyArray<HostConfigFieldDef> {
  return PUBLIC_CAN_I_USE_FIELDS.filter(
    (field) =>
      field.id === "blockModelOnlyCalls" ||
      field.id === "appsCap.contextDelivery" ||
      caniuseFieldHasPresetData(field, subjects),
  );
}

/** Client Compare uses the measured public rows plus protocol version. */
export function clientCompareFieldsWithData(
  subjects: Record<string, HostComparisonSubject>,
): ReadonlyArray<HostConfigFieldDef> {
  const publicFields = new Set(publicCaniuseFieldsWithData(subjects));
  return CLIENT_COMPARE_FIELDS.filter(
    (field) => field.id === "mcpProtocolVersion" || publicFields.has(field),
  );
}

/**
 * The MCP extension rows (Tasks, Skills over MCP, Events, Client Credentials).
 * Always listed, even before any client is probed: an untested row is the
 * point of the page until the probes run, and every cell says so.
 */
export const CANIUSE_EXTENSIONS: ReadonlyArray<CaniuseCapability> =
  CANIUSE_EXTENSION_ROWS;

// Only the public pages consolidate these rows. Signed-in Compare still
// exposes the underlying client settings.
const replacements = new Map<string, CaniuseCapability>();
for (const row of CANIUSE_EXTENSION_ROWS) {
  if (row.replacesFieldId) replacements.set(row.replacesFieldId, row);
}

export const CANIUSE_CAPABILITIES: ReadonlyArray<CaniuseCapability> = [
  ...PUBLIC_CAN_I_USE_FIELDS.filter((field) => !replacements.has(field.id)).map(
    (field) => ({
      slug: slugForField(field),
      field,
    }),
  ),
  ...CANIUSE_EXTENSIONS,
];

const capabilitiesBySlug = new Map<string, CaniuseCapability>();
const capabilitiesByFieldId = new Map<string, CaniuseCapability>();
for (const capability of CANIUSE_CAPABILITIES) {
  const duplicate = capabilitiesBySlug.get(capability.slug);
  if (duplicate) {
    throw new Error(
      `Duplicate caniuse capability slug "${capability.slug}" for ${duplicate.field.id} and ${capability.field.id}`,
    );
  }
  capabilitiesBySlug.set(capability.slug, capability);
  capabilitiesByFieldId.set(capability.field.id, capability);
}

// Old links (`/capabilities/event-delivery`, `/capabilities/skills-extension`)
// keep working: they resolve to the probe row that replaced them.
for (const field of PUBLIC_CAN_I_USE_FIELDS) {
  const replacement = replacements.get(field.id);
  if (!replacement) continue;
  const slug = slugForField(field);
  if (!capabilitiesBySlug.has(slug)) capabilitiesBySlug.set(slug, replacement);
  capabilitiesByFieldId.set(field.id, replacement);
}

export function getCaniuseCapabilityBySlug(
  slug: string | null | undefined,
): CaniuseCapability | null {
  return slug ? capabilitiesBySlug.get(slug) ?? null : null;
}

export function getCaniuseCapabilityForField(
  field: HostConfigFieldDef,
): CaniuseCapability | null {
  return capabilitiesByFieldId.get(field.id) ?? null;
}

/**
 * Every row the public caniuse.dev pages list: the measured host-config rows,
 * minus those an extension probe row replaces, then the extension rows.
 */
export function caniuseFieldsWithData(
  subjects: Record<string, HostComparisonSubject>,
): ReadonlyArray<HostConfigFieldDef> {
  return [
    ...publicCaniuseFieldsWithData(subjects).filter(
      (field) => !replacements.has(field.id),
    ),
    ...CANIUSE_EXTENSIONS.map(({ field }) => field),
  ];
}

export function buildCaniuseCapabilityPath(slug: string): string {
  return `/capabilities/${encodeURIComponent(slug)}`;
}

export function sortCaniusePresetHosts<T extends Pick<HostListItem, "hostId">>(
  hosts: ReadonlyArray<T>,
): T[] {
  const rank = new Map<string, number>(
    PUBLIC_CAN_I_USE_INLINE_PRESET_IDS.map((hostId, index) => [hostId, index]),
  );
  return [...hosts].sort((a, b) => {
    const aRank = rank.get(a.hostId) ?? Number.POSITIVE_INFINITY;
    const bRank = rank.get(b.hostId) ?? Number.POSITIVE_INFINITY;
    return aRank - bRank;
  });
}

export function getCaniuseSupportLevel(
  field: HostConfigFieldDef,
  config: HostConfigDtoV2,
): CaniuseSupportLevel {
  // These probe families were added after the catalog had shipped. An absent
  // value means we have not run that probe for this host yet — not that its
  // browser iframe, widget relay, or notification channel failed. Other
  // boolean rows retain their established absent = not supported semantics.
  if (
    (field.id.startsWith("toolResult.") ||
      field.id.startsWith("sandbox.browserStorage.") ||
      field.id === "blockModelOnlyCalls" ||
      YES_NO_FIELD_IDS.has(field.id) ||
      // MCPJam turns these on for every client; absent is that default, not
      // a measurement of the host.
      field.id === "webmcp" ||
      field.id.startsWith("appTools.") ||
      field.id.startsWith("toolListChanged.") ||
      // Enum rather than boolean, so it resolves to "neutral" rather than
      // undefined when unset — and "neutral" renders as "Not supported".
      // Without this an unprobed host publicly claims it cannot paginate.
      field.id === "paginationTraversal" ||
      // Same reasoning: once one host is measured the row appears, and the
      // hosts still queued behind it must read "Not yet tested" rather than
      // be published as silently abandoning every cancelled call. Per era,
      // because the two are measured independently.
      field.id.startsWith("toolCallCancellation.") ||
      // Absent is a real default for the sign-in actions (prompt on a 401,
      // pass through a `_meta` challenge), but for a host nobody measured it is
      // not a fact about that host.
      field.id === "unauthorizedChallenge" ||
      field.id === "toolResultAuthChallenge" ||
      // A client with no saved Event delivery has only MCPJam's default for
      // its style, which is not a measurement.
      field.id === "eventsDeliveryModes" ||
      // A catalog row reads `undefined` for an app or image value its probe
      // did not measure (see `untestedCatalogAppValue`), rather than the
      // client style's default. Missing resolved CSP subtypes are untested too.
      field.id.startsWith("appsCap.") ||
      field.id.startsWith("modelVisibleMcpToolResults.") ||
      field.id.startsWith("mcpToolResultImageRendering")) &&
    field.read(config) === undefined
  ) {
    return "untested";
  }
  const level = getSupportLevel(field, config);
  if (level !== null) return level;
  // The other boolean rows keep their established reading: absent is not
  // supported.
  if (field.kind.kind === "boolean" && field.read(config) === undefined) {
    return "neutral";
  }
  return "untested";
}

// Rows that describe a sandboxing choice rather than a feature a client can
// lack, so a measured `false` reads "No" instead of "Not supported".
const YES_NO_FIELD_IDS: ReadonlySet<string> = new Set([
  "sandbox.sameOriginAppIframe",
  "sandbox.doubleIframed",
]);

export function getCaniuseSupportLabel(
  level: CaniuseSupportLevel,
  fieldId?: string,
): string {
  if (fieldId?.startsWith("appsCap.messageContent.")) {
    if (level === "supported") return "Declared";
    if (level === "untested") return "Unverified";
    return "Undeclared";
  }
  if (fieldId !== undefined && YES_NO_FIELD_IDS.has(fieldId)) {
    if (level === "supported") return "Yes";
    if (level === "neutral" || level === "unsupported") return "No";
  }
  switch (level) {
    case "supported":
      return "Supported";
    case "partial":
      return "Partial";
    case "neutral":
    case "unsupported":
      return "Not supported";
    case "beta":
      return "Beta";
    case "untested":
      return "Not yet tested";
  }
}
