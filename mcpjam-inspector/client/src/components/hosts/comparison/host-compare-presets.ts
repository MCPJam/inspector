import type { HostConfigDtoWithCatalogFacts } from "@/lib/host-config-field-schema";
import type { HostListItem } from "@/hooks/useClients";
import { resolveHostStyleByName } from "@/lib/host-logo";
import { stableClientOrder } from "@/lib/client-display-name";
import type { HostComparisonSubject } from "@/lib/host-config-field-schema";
import {
  getCatalogHosts,
  getCatalogTemplate,
  type HostCompatCatalog,
} from "@mcpjam/sdk/host-compat";
import { MCPJAM_WEB_DEPLOYED_AT } from "@/generated/mcpjam-web-deployed-at";
import { resolveVerifiedAt } from "../verified-at";

/**
 * Static host profiles surfaced in Host Compare so a user can compare against
 * Claude / ChatGPT / Cursor / Copilot / Codex … without having created (or
 * connected) those hosts. Each preset is a synthetic, immediately-available
 * comparison subject derived from the catalog host row, never a real
 * `hosts:listHosts` row.
 */

/** Prefix that marks a synthetic preset host id (`preset:claude`, …). Chosen so
 * it can never collide with a Convex host id. */
export const PRESET_HOST_ID_PREFIX = "preset:";

export function isPresetHostId(hostId: string): boolean {
  return hostId.startsWith(PRESET_HOST_ID_PREFIX);
}

export interface PresetCompareEntries {
  /** Selector chips, in template order, appended after the real hosts. */
  hosts: HostListItem[];
  /** Ready-to-render subjects keyed by preset host id — no fetch required. */
  subjects: Record<string, HostComparisonSubject>;
}

interface PresetCompareOptions {
  excludedTemplateIds?: ReadonlySet<string>;
  mcpjamWebDeployedAt?: number | null;
}

/**
 * Build the preset selector chips + their comparison subjects from the live
 * host catalog. The matrix reads the same host object used for creation/update,
 * with only synthetic persisted fields stamped on for comparison.
 */
export function buildPresetCompareEntries(
  catalog: HostCompatCatalog,
  options: PresetCompareOptions = {},
): PresetCompareEntries {
  const hosts: HostListItem[] = [];
  const subjects: Record<string, HostComparisonSubject> = {};
  const mcpjamWebDeployedAt =
    options.mcpjamWebDeployedAt === undefined
      ? MCPJAM_WEB_DEPLOYED_AT
      : options.mcpjamWebDeployedAt;

  for (const host of getCatalogHosts(catalog)) {
    if (options.excludedTemplateIds?.has(host.id)) continue;

    const hostId = `${PRESET_HOST_ID_PREFIX}${host.id}`;
    const input = getCatalogTemplate(catalog, host.id);
    if (!input) continue;
    const config: HostConfigDtoWithCatalogFacts = {
      ...input,
      id: hostId,
      schemaVersion: 2,
      // The catalog row knows every era the client speaks; the template's
      // `initialize` list only carries the legacy ones. Carry the catalog
      // fact so the comparison shows real support, not the handshake list.
      supportedProtocolVersions: host.supportedProtocolVersions,
      mcpSkillsInteractiveSince: host.mcpSkillsInteractiveSince,
      // Lets a row distinguish "probed and absent" from "never probed".
      provenance: host.provenance,
      // Lets the display-mode rows stay blank for a host that shows no
      // widgets at all, instead of printing the no-claims filler.
      rendersMcpApps: host.rendersMcpApps,
      doubleIframed: host.doubleIframed,
      // Both style themes for hosts that resolve their tokens per theme;
      // hostContext.styles can only carry the one the host announces.
      styleVariablesByTheme: host.styleVariablesByTheme,
      // MCP extension probe results; absent means every extension is untested.
      extensionProbeResults: host.extensionProbeResults,
    } as HostConfigDtoWithCatalogFacts;

    // getCatalogTemplate returns a deep copy. Hide unconfirmed defaults
    // only in comparisons, keeping the actual client switches off.
    for (const tool of host.unconfirmedTools ?? []) {
      const profile = config.mcpProfile;
      if (tool === "webmcp") delete profile?.webmcp;
      if (tool === "apps.appTools.mcpApps")
        delete profile?.apps?.appTools?.mcpApps;
      if (tool === "apps.appTools.webmcp")
        delete profile?.apps?.appTools?.webmcp;
    }

    hosts.push({
      hostId,
      name: host.label,
      displayName: host.label,
      hostConfigId: hostId,
      modelId: config.modelId,
      serverCount: 0,
      createdAt: 0,
      updatedAt: 0,
    });

    subjects[hostId] = {
      hostId,
      hostName: host.label,
      hostStyle: config.hostStyle,
      configHashShort: host.id,
      verifiedAt: resolveVerifiedAt(
        host.id,
        host.verifiedAt,
        mcpjamWebDeployedAt,
      ),
      config,
    };
  }

  return { hosts, subjects };
}

/**
 * Move MCPJam's own row out of the leading chips without removing it.
 *
 * MCPJam is the emulator doing the comparing, so it should not occupy one of
 * the inline chip slots reserved for the clients you are actually comparing —
 * but it stays selectable, on both surfaces.
 *
 * Three signals, because no single one covers every case:
 *
 * - `preset:mcpjam` — the catalog row. Exact, always available.
 * - `subjectsByHost[id].hostStyle` — the truth for a live host, but subjects
 *   are only loaded for SELECTED hosts, so an unselected one has none.
 * - the host NAME — the fallback that covers exactly that gap. It is the same
 *   signal `resolveHostLogoByName` already uses to draw the chip's logo, so a
 *   chip showing the MCPJam mark and a chip being demoted agree by
 *   construction.
 *
 * Stable: everything else keeps its relative order.
 */
export function demoteMcpjamHosts<
  T extends Pick<HostListItem, "hostId"> & { name?: string },
>(
  hosts: ReadonlyArray<T>,
  subjectsByHost: Readonly<Record<string, { hostStyle?: string }>> = {},
): T[] {
  const isMcpjam = (host: T) =>
    host.hostId === `${PRESET_HOST_ID_PREFIX}mcpjam` ||
    subjectsByHost[host.hostId]?.hostStyle === "mcpjam" ||
    (host.name !== undefined && /mcpjam/i.test(host.name));
  const rest = hosts.filter((host) => !isMcpjam(host));
  if (rest.length === hosts.length) return [...hosts];
  return [...rest, ...hosts.filter(isMcpjam)];
}

/**
 * The catalog host id a compare entry stands for, or `null` when nothing
 * identifies it.
 *
 * Three signals, strongest first. A preset carries the id in its own hostId. A
 * live host's style is authoritative but only exists once its subject has
 * loaded, and subjects load for SELECTED hosts only. The name is the fallback
 * that covers the gap — and it is the same signal the chip's own logo lookup
 * uses, so what a row looks like and what it is treated as cannot disagree.
 */
export function resolveCompareHostStyle(
  host: Pick<HostListItem, "hostId"> & {
    name?: string;
    hostStyle?: string | null;
  },
  subjectsByHost: Readonly<Record<string, { hostStyle?: string }>> = {},
): string | null {
  if (isPresetHostId(host.hostId)) {
    return host.hostId.slice(PRESET_HOST_ID_PREFIX.length);
  }
  // The list query's own value, present for every host whether or not it is
  // selected. This is what keeps the answer stable: reading the style from a
  // loaded subject alone made it depend on selection, so a host named "Claude"
  // but styled `agentcore` shadowed the Claude preset until you selected it,
  // and stopped shadowing once you did.
  if (host.hostStyle) return host.hostStyle;
  const style = subjectsByHost[host.hostId]?.hostStyle;
  if (style) return style;
  // Last resort, for a backend too old to send `hostStyle`. Wrong for a host
  // whose name does not match its style, which is precisely why it ranks below
  // both real signals rather than above them.
  return host.name ? resolveHostStyleByName(host.name) : null;
}

/**
 * Drop the catalog preset for any host style the user already has a real client
 * for.
 *
 * The two lists are built independently — `useHostList` for live hosts,
 * `buildPresetCompareEntries` for the catalog — and then concatenated, so
 * nothing reconciled them. A project with an MCPJam client got both it and
 * `preset:mcpjam`, two rows with the same name and logo and no way to tell them
 * apart.
 *
 * The live host wins: it is the one the user can edit, select and verify
 * against. The preset is a read-only stand-in for a client you do NOT have.
 */
export function dropPresetsShadowedByLiveHosts<
  T extends Pick<HostListItem, "hostId"> & { name?: string },
>(
  liveHosts: ReadonlyArray<T>,
  presets: ReadonlyArray<T>,
  subjectsByHost: Readonly<Record<string, { hostStyle?: string }>> = {},
): T[] {
  const covered = new Set(
    liveHosts
      .map((host) => resolveCompareHostStyle(host, subjectsByHost))
      .filter((style): style is string => style !== null),
  );
  if (covered.size === 0) return [...presets];
  return presets.filter(
    (preset) => !covered.has(resolveCompareHostStyle(preset, subjectsByHost)!),
  );
}

/**
 * Rewrite selected preset ids onto the live hosts that shadowed them.
 *
 * Dropping a preset the user already owns removes it from the selectable set,
 * so any selection naming it — the ChatGPT + Claude default, or a stored one
 * from before they created the client — reconciles it away and the column just
 * disappears. The user asked to compare that client; owning a real one should
 * upgrade the column, not delete it.
 *
 * Ids with no live counterpart pass through untouched, and a live host already
 * in the selection does not get added twice.
 */
export function remapShadowedSelection<
  T extends Pick<HostListItem, "hostId"> & {
    name?: string;
    hostStyle?: string | null;
    createdAt?: number;
  },
>(
  selection: ReadonlyArray<string>,
  liveHosts: ReadonlyArray<T>,
  subjectsByHost: Readonly<Record<string, { hostStyle?: string }>> = {},
): string[] {
  // Oldest first, by the SAME comparator that allocates display names. Taking
  // whatever the list query returned first would disagree with it whenever the
  // two orders differ, and the upgraded column would read "Claude #2" with
  // plain "Claude" sitting beside it.
  const byNameOwnership = [...liveHosts].sort((left, right) =>
    stableClientOrder(
      { hostId: left.hostId, createdAt: left.createdAt ?? 0 },
      { hostId: right.hostId, createdAt: right.createdAt ?? 0 },
    ),
  );

  const liveByStyle = new Map<string, string>();
  for (const host of byNameOwnership) {
    const style = resolveCompareHostStyle(host, subjectsByHost);
    if (style && !liveByStyle.has(style)) liveByStyle.set(style, host.hostId);
  }
  if (liveByStyle.size === 0) return [...selection];

  const seen = new Set<string>();
  const out: string[] = [];
  for (const hostId of selection) {
    const style = isPresetHostId(hostId)
      ? hostId.slice(PRESET_HOST_ID_PREFIX.length)
      : null;
    const mapped = (style && liveByStyle.get(style)) || hostId;
    if (seen.has(mapped)) continue;
    seen.add(mapped);
    out.push(mapped);
  }
  return out;
}
