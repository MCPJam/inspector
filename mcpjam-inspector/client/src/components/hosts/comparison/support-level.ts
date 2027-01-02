/**
 * caniuse-style support semantics for the host comparison matrix.
 *
 * Single source of truth: chips, the per-row coverage stat, the support
 * filters, and the caveat footnotes ALL derive from these helpers so they can
 * never drift apart. A field is "support-shaped" when its kind is `boolean`,
 * `tri-state`, `capability`, `mode-set`, a support-mapped `enum`, or an
 * `extension-probe`; every other kind is a scalar/data value that renders as
 * plain text (no chip, no coverage).
 *
 * `untested` is a level with no reading behind it, so it joins no coverage
 * count and no support filter, the same way an unmeasured boolean (`null`)
 * joins none.
 */

import type { HostConfigDtoV2 } from "@/lib/client-config-v2";
import {
  eventModes,
  extensionProbeNotes,
  extensionSupportLevel,
  usesTasksDeclaration,
} from "./caniuse-extension-probes";
import type { ExtensionProbeResult } from "@mcpjam/sdk/host-compat";
import {
  fieldDiverges,
  HOST_CONFIG_FIELDS,
  hostConfigField,
  NOT_SUPPORTED,
  type HostConfigFieldDef,
  type SupportLevel,
} from "@/lib/host-config-field-schema";

/**
 * caniuse-grade support level for one (field, host) pair. The type lives in the
 * field schema (so it can declare enum→level maps); re-exported here for the
 * comparison components that have always imported it from this module.
 * - `supported`  — capability advertised / boolean `Yes` / tri-state `On`
 * - `partial`    — tri-state `Auto` (host decides), or advertised-with-caveat
 * - `neutral`    — known-off / not advertised (a fact, not a failure)
 * - `unsupported`— an explicit "not supported" (a probe ran and found nothing)
 * - `beta`       — works only with a vendor flag or preview turned on
 * - `untested`   — no reading yet; never shown as "Not supported"
 */
export type { SupportLevel } from "@/lib/host-config-field-schema";

/** Kind-based: support-shaped fields get chips/coverage; everything else stays plain. */
export function isSupportField(field: HostConfigFieldDef): boolean {
  const k = field.kind;
  return (
    k.kind === "boolean" ||
    k.kind === "tri-state" ||
    k.kind === "capability" ||
    k.kind === "mode-set" ||
    k.kind === "extension-probe" ||
    (k.kind === "enum" && !!k.support)
  );
}

/**
 * Resolve a field's support level for one host. Returns `null` for
 * non-support-shaped fields (scalars, strings, data objects) and for a
 * boolean nobody measured.
 */
export function getSupportLevel(
  field: HostConfigFieldDef,
  cfg: HostConfigDtoV2
): SupportLevel | null {
  const value = field.read(cfg);
  // An explicit "we know this host does not have it", which the cell renders
  // as an unsupported chip. Summarize it the same way, or coverage and the
  // support filters disagree with what is on screen.
  if (value === NOT_SUPPORTED) return "unsupported";
  switch (field.kind.kind) {
    case "boolean":
      // Undefined means nobody measured it: a probe row not run yet, or a
      // value a catalog row left out. The matrix shows "—" for it, so it joins
      // no bucket, filter or coverage count either.
      if (value === undefined) return null;
      return value === true ? "supported" : "neutral";
    case "tri-state":
      if (value === true) return "supported";
      if (value === false) return "neutral";
      return "partial"; // undefined = Auto / host decides
    case "capability": {
      if (value === undefined || value === null) return "neutral";
      if (typeof value === "object") {
        // Only genuine downgrades drop the level. `listChanged: false` is a
        // downgrade (→ partial); the other caveats from `getCapabilityCaveats`
        // (sampling-with-tools, non-empty experimental) are "yes, and" info
        // notes on a fully-advertised capability, so they stay `supported` —
        // the footnote and the level are intentionally independent.
        if ((value as Record<string, unknown>).listChanged === false) {
          return "partial";
        }
        if (
          field.id === "capabilities.skillsExtension" &&
          "interactiveSince" in value
        ) {
          return "partial";
        }
        return "supported";
      }
      return "neutral";
    }
    case "enum": {
      // Only enums that declare a support map are support-shaped; the rest
      // (protocol version, CSP mode, …) render as plain text.
      const map = field.kind.support;
      if (!map) return null;
      if (typeof value !== "string") return "neutral";
      return map[value] ?? "neutral";
    }
    case "extension-probe":
      if (field.kind.extension === "tasks" && usesTasksDeclaration(cfg)) {
        return "supported";
      }
      // The CLI beta supplies a profile rating only until there is a run.
      // Keep probe evidence and its date tied to the actual result.
      if (
        field.kind.extension === "skills" &&
        value === undefined &&
        getSupportLevel(hostConfigField("capabilities.skillsExtension"), cfg) === "partial"
      ) {
        return "partial";
      }
      if (field.kind.extension === "events") {
        const modes = eventModes(cfg);
        if (modes) return modes.length ? "supported" : "unsupported";
      }
      return extensionSupportLevel(value as ExtensionProbeResult | undefined);
    case "mode-set": {
      // Aggregate a set of modes into one level: all candidates present →
      // supported, only the baseline every host has (`kind.baseline`, default
      // 1) → neutral, some-but-not-all → partial. The matrix cell still renders the per-mode chips; this is the
      // single-level summary used by coverage / filters / the list view.
      //
      // Count membership of the declared candidates (matching the cell's
      // `Set` check) rather than `value.length`, so duplicate or unknown
      // entries can't disagree with what the grid shows.
      const modes = field.kind.modes;
      const set = new Set(Array.isArray(value) ? (value as string[]) : []);
      const present = modes.filter((m) => set.has(m)).length;
      if (present >= modes.length) return "supported";
      if (present <= (field.kind.baseline ?? 1)) return "neutral";
      return "partial";
    }
    default:
      return null;
  }
}

/**
 * Measured support levels across every host for one row (support-shaped
 * fields only). Untested hosts are left out: they have no reading to count.
 */
export function rowSupportLevels(
  field: HostConfigFieldDef,
  configs: ReadonlyArray<HostConfigDtoV2>
): SupportLevel[] {
  return configs
    .map((c) => getSupportLevel(field, c))
    .filter((l): l is SupportLevel => l !== null && l !== "untested");
}

/** Levels that count as limited support: the "partial" filter's bucket. */
function isLimitedLevel(level: SupportLevel): boolean {
  return level === "partial" || level === "beta";
}

/**
 * caniuse "global support" equivalent: how many hosts support this row.
 * `null` for non-support rows or when there are no hosts.
 */
export function rowCoverage(
  field: HostConfigFieldDef,
  configs: ReadonlyArray<HostConfigDtoV2>
): { supported: number; total: number } | null {
  if (!isSupportField(field)) return null;
  const levels = rowSupportLevels(field, configs);
  if (levels.length === 0) return null;
  return {
    supported: levels.filter((l) => l === "supported").length,
    total: levels.length,
  };
}

export type SupportFilterMode = "all" | "missing" | "partial" | "supported";

/** Whether a row survives the active support filter. Scalar rows fail every non-`all` filter. */
export function rowPassesSupportFilter(
  field: HostConfigFieldDef,
  configs: ReadonlyArray<HostConfigDtoV2>,
  mode: SupportFilterMode
): boolean {
  if (mode === "all") return true;
  if (!isSupportField(field)) return false;
  const levels = rowSupportLevels(field, configs);
  if (levels.length === 0) return false;
  switch (mode) {
    case "missing":
      return levels.some((l) => l === "neutral" || l === "unsupported");
    case "partial":
      return levels.some(isLimitedLevel);
    case "supported":
      return levels.every((l) => l === "supported");
  }
}

export function cellPassesSupportFilter(
  field: HostConfigFieldDef,
  config: HostConfigDtoV2,
  mode: SupportFilterMode
): boolean {
  if (mode === "all") return true;
  const level = getSupportLevel(field, config);
  if (level === null || level === "untested") return false;
  switch (mode) {
    case "missing":
      return level === "neutral" || level === "unsupported";
    case "partial":
      return isLimitedLevel(level);
    case "supported":
      return level === "supported";
  }
}

function normalizeFieldSearchText(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Free-text match against a field's label / subsection / description / id / path. */
export function fieldMatchesQuery(
  field: HostConfigFieldDef,
  loweredQuery: string
): boolean {
  const queryTokens = normalizeFieldSearchText(loweredQuery)
    .split(/\s+/)
    .filter(Boolean);
  if (queryTokens.length === 0) return true;

  const haystackTokens = normalizeFieldSearchText(
    [
      field.id,
      field.label,
      field.subsection,
      field.path,
      field.description ?? "",
    ].join(" ")
  )
    .split(/\s+/)
    .filter(Boolean);
  return queryTokens.every((part) =>
    haystackTokens.some((token) => token.startsWith(part))
  );
}

/**
 * The set of field ids visible after applying the diverging toggle, the support
 * filter, and the search query. Shared by the matrix (which rows to render) and
 * the container (the "N / M fields" count) so they never disagree.
 */
export function computeVisibleFieldIds(args: {
  fields?: ReadonlyArray<HostConfigFieldDef>;
  configs: ReadonlyArray<HostConfigDtoV2>;
  divergingOnly: boolean;
  supportFilter: SupportFilterMode;
  searchQuery: string;
  /**
   * The row a `?capability=` link restored. It is shown alone when it passes
   * the other filters, so "Events" doesn't also pull in Event delivery; a
   * typed query, or a restored row the filters hide, matches as free text.
   */
  capabilityFieldId?: string | null;
}): Set<string> {
  const q = args.searchQuery.trim().toLowerCase();
  const passing = (args.fields ?? HOST_CONFIG_FIELDS).filter(
    (field) =>
      (!args.divergingOnly || fieldDiverges(field, args.configs)) &&
      rowPassesSupportFilter(field, args.configs, args.supportFilter),
  );
  const restored = passing.find(({ id }) => id === args.capabilityFieldId);
  if (restored) return new Set([restored.id]);
  const set = new Set<string>();
  for (const field of passing) {
    if (!fieldMatchesQuery(field, q)) continue;
    set.add(field.id);
  }
  return set;
}

/**
 * Per-cell caveats — the "yes, with caveats" footnotes. Small, extensible
 * rule registry; returns `[]` when the value is clean. Capability values and
 * extension probe results (deviations, the beta flag) carry caveats.
 */
export function getCapabilityCaveats(
  field: HostConfigFieldDef,
  cfg: HostConfigDtoV2
): string[] {
  if (field.kind.kind === "extension-probe") {
    const result = field.read(cfg) as ExtensionProbeResult | undefined;
    if (!result && field.kind.extension === "skills") {
      return getCapabilityCaveats(hostConfigField("capabilities.skillsExtension"), cfg);
    }
    return extensionProbeNotes(result);
  }
  const caveats: string[] = [];
  if (field.kind.kind !== "capability") return caveats;
  const value = field.read(cfg);
  if (!value || typeof value !== "object") return caveats;
  const rec = value as Record<string, unknown>;

  if (rec.listChanged === false) {
    caveats.push("Supported without list-changed notifications.");
  }
  if (field.id === "capabilities.sampling" && "tools" in rec) {
    caveats.push("Supports tool use in sampling (SEP-1577).");
  }
  if (
    field.id === "capabilities.skillsExtension" &&
    typeof rec.interactiveSince === "string"
  ) {
    caveats.push(
      `Beta in interactive terminal sessions on v${rec.interactiveSince} and later with supported models.`,
    );
  }
  if (field.id === "capabilities.elicitation") {
    const modes = ["form", "url"].filter((mode) => mode in rec);
    if (modes.length > 0) {
      caveats.push(`Advertises ${modes.map((mode) => mode === "url" ? "URL" : mode).join(" and ")} elicitation.`);
    }
  }
  if (field.id === "capabilities.experimental" && Object.keys(rec).length > 0) {
    caveats.push("Vendor / experimental — outside the core capability set.");
  }
  return caveats;
}
