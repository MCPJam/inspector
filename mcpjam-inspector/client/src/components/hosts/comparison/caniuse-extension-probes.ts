import { readEventsHostSetting } from "@mcpjam/sdk/browser";
import type {
  ExtensionKey,
  ExtensionProbeResult,
  ExtensionSupportLevel,
} from "@mcpjam/sdk/host-compat";
import type {
  HostConfigDtoWithCatalogFacts,
  HostConfigFieldDef,
  SupportLevel,
} from "@/lib/host-config-field-schema";
import type { HostConfigDtoV2 } from "@/lib/client-config-v2";
import { formatVerifiedAt } from "../verified-at";

/**
 * The four MCP extensions probed per client (Kestral KES-1313). Results come
 * from the host catalog's `extensionProbeResults`, written by the prober, so a
 * probe re-run reaches caniuse.dev when the catalog is republished.
 */

interface ExtensionRow {
  replacesFieldId?: string;
  extension: ExtensionKey;
  /** Public URL. Tasks keeps the slug it shipped with. */
  slug: string;
  label: string;
  description: string;
}

const EXTENSION_ROWS: ReadonlyArray<ExtensionRow> = [
  {
    extension: "tasks",
    slug: "mcp-tasks",
    label: "Tasks",
    description: "Run long-lived MCP operations and check their progress.",
  },
  {
    extension: "skills",
    replacesFieldId: "capabilities.skillsExtension",
    slug: "skills-over-mcp",
    label: "Skills over MCP",
    description: "Load and use the Agent Skills a server serves.",
  },
  {
    extension: "events",
    replacesFieldId: "eventsDeliveryModes",
    slug: "mcp-events",
    label: "Events",
    description: "Subscribe to events a server publishes and act on them.",
  },
  {
    extension: "client-credentials",
    slug: "client-credentials",
    label: "Client Credentials",
    description:
      "Authorize with the OAuth client credentials grant, without a user signing in.",
  },
];

export function extensionFieldId(extension: ExtensionKey): string {
  return `extensions.${extension}`;
}

/**
 * The client's probe result for one extension, or `undefined` when no run is
 * on file. Should a catalog carry two for one extension, the newest wins.
 */
export function readExtensionProbe(
  cfg: HostConfigDtoV2,
  extension: ExtensionKey,
): ExtensionProbeResult | undefined {
  const results = (cfg as HostConfigDtoWithCatalogFacts).extensionProbeResults;
  let latest: ExtensionProbeResult | undefined;
  for (const result of results ?? []) {
    if (result.extension !== extension) continue;
    if (!latest || Date.parse(result.testedAt) > Date.parse(latest.testedAt)) {
      latest = result;
    }
  }
  return latest;
}

// A profile can document delivery even when the run never listed events.
export function eventModes(config: HostConfigDtoV2) {
  const setting = readEventsHostSetting(config);
  return setting.kind === "valid" ? setting.modes : undefined;
}

// A completed Tasks probe takes precedence over a client declaration.
export function usesTasksDeclaration(cfg: HostConfigDtoV2): boolean {
  const result = readExtensionProbe(cfg, "tasks");
  if (result && result.level !== "untested") return false;
  if (result?.advertised != null) return result.advertised;

  const extensions = cfg.clientCapabilities?.extensions;
  if (
    !extensions ||
    typeof extensions !== "object" ||
    !("io.modelcontextprotocol/tasks" in extensions)
  ) {
    return false;
  }
  const tasks = extensions["io.modelcontextprotocol/tasks"];
  return tasks !== null && typeof tasks === "object" && !Array.isArray(tasks);
}

export const CANIUSE_EXTENSION_ROWS: ReadonlyArray<{
  slug: string;
  field: HostConfigFieldDef;
  replacesFieldId?: string;
}> = EXTENSION_ROWS.map(
  ({ extension, slug, label, description, replacesFieldId }) => ({
    replacesFieldId,
    slug,
    field: {
      id: extensionFieldId(extension),
      section: "protocol",
      subsection: "Extensions",
      label,
      path: `extensionProbeResults[${extension}]`,
      description,
      kind: { kind: "extension-probe", extension },
      read: (cfg) => readExtensionProbe(cfg, extension),
    },
  }),
);

export const CANIUSE_EXTENSION_FIELDS: ReadonlyArray<HostConfigFieldDef> =
  CANIUSE_EXTENSION_ROWS.map(({ field }) => field);

// A client that supports an extension behind a flag counts as supporting it.
// The flag shows as a caveat on the result instead of a level of its own.
const PROBE_LEVEL_TO_SUPPORT: Readonly<
  Record<ExtensionSupportLevel, SupportLevel>
> = {
  supported: "supported",
  partial: "partial",
  beta: "supported",
  unsupported: "unsupported",
  untested: "untested",
};

/** Probe level → chip level. No result on file reads as untested. */
export function extensionSupportLevel(
  result: ExtensionProbeResult | undefined,
): SupportLevel {
  return result ? PROBE_LEVEL_TO_SUPPORT[result.level] : "untested";
}

/**
 * The "how does it differ" notes for a cell: each deviation for a partial
 * result, the flag for one behind a flag. Empty otherwise.
 */
export function extensionProbeNotes(
  result: ExtensionProbeResult | undefined,
): string[] {
  if (!result) return [];
  if (result.level === "beta") {
    const flag = result.betaFlag
      ? `This feature needs ${result.betaFlag} turned on.`
      : "This feature needs a vendor flag turned on.";
    return [flag, ...result.deviations];
  }
  if (result.level === "partial") return [...result.deviations];
  return [];
}

export interface ExtensionProbeEvidence {
  level: SupportLevel;
  /** Works only with a vendor flag or preview turned on. */
  behindFlag: boolean;
  /** Client version from initialize, or null when the client sent none. */
  clientVersion: string | null;
  /** Formatted test date. */
  testedOn: string;
  dateLabel: string;
  runUrl: string | null;
  notes: string[];
}

/**
 * How long the prober keeps a run readable (`RUN_TTL_MS` in its
 * `probe-runs.ts`). After that `GET /runs/:code` answers 404, so an older
 * result keeps its level and date but drops the link.
 */
export const PROBE_RUN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A host run can finish without exercising this extension. Keep its evidence
 * even after the link expires, but omit untested placeholders without a run.
 */
export function extensionProbeEvidence(
  result: ExtensionProbeResult | undefined,
  now = Date.now(),
): ExtensionProbeEvidence | null {
  if (!result || (result.level === "untested" && !result.runUrl)) return null;
  const testedAt = Date.parse(result.testedAt);
  const runLive = Number.isFinite(testedAt) && now - testedAt < PROBE_RUN_TTL_MS;
  const testedOn = formatVerifiedAt(
    Number.isFinite(testedAt) ? testedAt : undefined,
  );
  return {
    level: extensionSupportLevel(result),
    behindFlag: result.level === "beta",
    clientVersion: result.client?.version || null,
    testedOn,
    dateLabel: result.level === "untested" ? `Run ${testedOn}` : `Tested ${testedOn}`,
    runUrl: runLive ? result.runUrl : null,
    notes: extensionProbeNotes(result),
  };
}

/** Evidence for a field that is an extension row; `null` for any other field. */
export function fieldExtensionEvidence(
  field: HostConfigFieldDef,
  cfg: HostConfigDtoV2,
): ExtensionProbeEvidence | null {
  if (field.kind.kind !== "extension-probe") return null;
  return extensionProbeEvidence(readExtensionProbe(cfg, field.kind.extension));
}
