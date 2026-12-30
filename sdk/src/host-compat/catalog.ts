import { retiredTemplateError } from "../host-config/templates/retired.js";
import type { McpAppsCapabilities } from "../host-config/types.js";
import type { SeededHostConfigInput } from "../host-config/templates/index.js";
import { MCP_APPS_NO_CLAIMS } from "./capabilities.js";
import { BUNDLED_HOST_COMPAT_CATALOG } from "./catalog.generated.js";
import {
  evaluateAllHosts,
  type EvaluateAllHostsOptions,
  type HostCompatEvaluation,
} from "./evaluator.js";
import { hostConfigFieldsToImageSupport } from "./image-support.js";
import type { ExtensionProbeResult } from "./extension-probe-result.js";
import type { ModelVisibilityEvidence } from "./model-visibility.js";
import type { HostCompatToolsInput } from "./server-requirements.js";
import { withToolResultAuthChallengeFindings } from "./tool-auth-compatibility.js";
import type {
  CompatProvenance,
  HostCompatProfile,
  HostImageSupport,
} from "./types.js";

export type DocumentedCapabilityEvidence = {
  status: "supported" | "unsupported" | "limited";
  mcpAppsEquivalent?: string;
  note?: string;
};

export type HostCompatibilityEvidence = {
  profileLabel: string;
  sourceUrl: string;
  sourceUpdatedAt: number;
  componentBridge: Record<string, DocumentedCapabilityEvidence>;
  toolDescriptorMeta: Record<string, DocumentedCapabilityEvidence>;
  toolAnnotations: Record<string, DocumentedCapabilityEvidence>;
  componentResourceMeta: Record<string, DocumentedCapabilityEvidence>;
  cspProperties: Record<string, DocumentedCapabilityEvidence>;
  hostProvidedToolResultMeta: Record<string, DocumentedCapabilityEvidence>;
  clientProvidedMeta: Record<string, DocumentedCapabilityEvidence>;
  deployment: {
    supportedUiStandards: string[];
    productionAuthentication: string[];
    developmentAuthentication: string[];
    widgetHostPattern: string;
    oauthRedirectUris: Array<{ surface: string; uri: string }>;
    entraSsoRedirectUris: Array<{ surface: string; uri: string }>;
    minimumAgentsToolkitVersion: string;
    defaultToolDiscovery: string;
    notes: string[];
  };
};

/**
 * The host-compat catalog facts as pure data. The live backend catalog is the
 * normal source of truth; the SDK carries a generated fallback snapshot for
 * offline/CLI/dev paths.
 */

type HostCatalogMetadata = {
  id: string;
  label: string;
  provenance: CompatProvenance;
  rendersMcpApps: boolean;
  /** Observed intermediate frame. Absent when unknown. Never emulated. */
  doubleIframed?: boolean;
  /** Tool switches defaulted off without a measured denial. */
  unconfirmedTools?: Array<
    "webmcp" | "apps.appTools.mcpApps" | "apps.appTools.webmcp"
  >;
  /**
   * MCP base-protocol versions this host advertises. Omitted when the template
   * doesn't pin a version.
   */
  supportedProtocolVersions?: string[];
  /** When this host's facts were last verified (ms epoch). */
  verifiedAt?: number;
  /** Tool-result image handling (see `HostImageSupport`). */
  imageSupport?: HostImageSupport;
  /** Structured vendor-document evidence that does not shape execution. */
  compatibilityEvidence?: HostCompatibilityEvidence;
  /**
   * Style variables per theme, for hosts that resolve their tokens and send
   * literals rather than `light-dark(…)`. The host config carries only the one
   * theme the emulated host announces, so the pair lives here; each side is
   * optional because a host may have been probed in a single theme.
   */
  styleVariablesByTheme?: {
    light?: Record<string, string>;
    dark?: Record<string, string>;
  };
  /**
   * MCP extension probe results, at most one per extension. Absent or missing
   * an extension means no completed run: readers show "Untested".
   */
  extensionProbeResults?: ExtensionProbeResult[];
  modelVisibility?: ModelVisibilityEvidence[];
};

/**
 * One catalog host. Compare/display facts and the creation config live on the
 * same object.
 */
export type HostCompatCatalogHost = HostCatalogMetadata & SeededHostConfigInput;

/**
 * The catalog document served by the backend and proxied by the inspector.
 * `hostsById` is the single source of truth for each built-in host style.
 */
export type HostCompatCatalog = {
  piModelVisibility?: ModelVisibilityEvidence[];
  hostsById: Record<string, HostCompatCatalogHost>;
};

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Recursively freeze a value in place. The catalog module's invariant: shared
 * catalog/profile source data is frozen; anything handed to a caller for
 * mutation should be copied first.
 */
function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object") {
    if (!Object.isFrozen(value)) Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

let cachedBundledCatalog: HostCompatCatalog | null = null;

/**
 * The SDK's bundled fallback catalog. Generated from the backend seed during
 * release/build workflow; stale between releases by design. Deep-frozen and
 * shared so consumers cannot accidentally mutate process-wide fallback facts.
 */
export function bundledHostCompatCatalog(): HostCompatCatalog {
  cachedBundledCatalog ??= deepFreeze(
    hydrateHostCompatCatalog(cloneJson(BUNDLED_HOST_COMPAT_CATALOG))
  );
  return cachedBundledCatalog;
}

/**
 * Return a catalog whose `hostsById` entries are directly usable as full host
 * objects. `imageSupport` is a compare/display summary derived from the
 * concrete host-template image fields.
 */
export function hydrateHostCompatCatalog(
  catalog: HostCompatCatalog
): HostCompatCatalog {
  return {
    ...catalog,
    hostsById: Object.fromEntries(
      availableHosts(catalog).map(([id, host]) => [
        id,
        hydrateCatalogHost(host),
      ])
    ),
  };
}

function hydrateCatalogHost(
  host: HostCompatCatalogHost
): HostCompatCatalogHost {
  const imageSupport =
    hostConfigFieldsToImageSupport(host) ?? host.imageSupport;
  return {
    ...host,
    ...(imageSupport ? { imageSupport } : undefined),
  };
}

export function getTemplateMcpAppsCapabilities(
  catalog: HostCompatCatalog,
  hostStyle: string
): McpAppsCapabilities | undefined {
  // Saved clients can inherit App permissions even after their template
  // leaves the public catalog. Keep this fallback out of template seeding.
  const savedOnly =
    catalog === cachedBundledCatalog && retiredTemplateError(hostStyle);
  const host = getCatalogHost(
    savedOnly ? BUNDLED_HOST_COMPAT_CATALOG : catalog,
    hostStyle
  );
  const apps = host?.mcpProfile?.apps as
    | { mcpAppsOverrides?: McpAppsCapabilities }
    | undefined;
  const overrides = apps?.mcpAppsOverrides;
  return savedOnly && overrides ? cloneJson(overrides) : overrides;
}

export function getCatalogHost(
  catalog: HostCompatCatalog,
  hostStyle: string
): HostCompatCatalogHost | undefined {
  const host = Object.hasOwn(catalog.hostsById, hostStyle)
    ? catalog.hostsById[hostStyle]
    : undefined;
  return host ? hydrateCatalogHost(host) : undefined;
}

export function getCatalogTemplate(
  catalog: HostCompatCatalog,
  hostStyle: string
): SeededHostConfigInput | undefined {
  if (retiredTemplateError(hostStyle)) return undefined;
  const host = getCatalogHost(catalog, hostStyle);
  if (!host) return undefined;
  return cloneJson(hostConfigFromCatalogHost(host));
}

// A cached or bundled catalog may predate the retirement of a preset.
function availableHosts(catalog: HostCompatCatalog) {
  return Object.entries(catalog.hostsById).filter(
    ([id]) => !retiredTemplateError(id)
  );
}

export function getCatalogHosts(
  catalog: HostCompatCatalog
): HostCompatCatalogHost[] {
  return availableHosts(catalog).map(([, host]) => hydrateCatalogHost(host));
}

function hostConfigFromCatalogHost(
  host: HostCompatCatalogHost
): SeededHostConfigInput {
  const {
    id: _id,
    label: _label,
    provenance: _provenance,
    rendersMcpApps: _rendersMcpApps,
    doubleIframed: _doubleIframed,
    unconfirmedTools: _unconfirmedTools,
    supportedProtocolVersions: _supportedProtocolVersions,
    verifiedAt: _verifiedAt,
    imageSupport: _imageSupport,
    compatibilityEvidence: _compatibilityEvidence,
    styleVariablesByTheme: _styleVariablesByTheme,
    extensionProbeResults: _extensionProbeResults,
    modelVisibility: _modelVisibility,
    ...config
  } = host;
  // The rest object is a real host config that callers save back through
  // `hosts:updateHost`, whose validator rejects unknown fields. So every
  // metadata-only key has to be named above: miss one and the leak only shows
  // up as a server-side ArgumentValidationError at save time. This assignment
  // stops compiling the moment `HostCatalogMetadata` gains a key that is not
  // destructured out.
  const _noMetadataLeak: [
    Extract<keyof typeof config, MetadataOnlyKey>,
  ] extends [never]
    ? true
    : ["metadata key leaks into host config", keyof typeof config] = true;
  void _noMetadataLeak;
  return config;
}

/** Catalog facts that describe a host but are not part of its saved config. */
type MetadataOnlyKey = Exclude<
  keyof HostCatalogMetadata,
  keyof SeededHostConfigInput
>;

function templateRendersOpenAiApps(
  host: HostCompatCatalogHost | undefined
): boolean {
  const apps = host?.mcpProfile?.apps as
    | { compatRuntime?: { openaiApps?: boolean } }
    | undefined;
  return apps?.compatRuntime?.openaiApps === true;
}

/**
 * Pull the exact sandbox permission allowlist out of a host template. Keep an
 * empty allowlist: it is an explicit host decision, not the same as absent
 * catalog data.
 */
function getTemplateSandboxPermissionAllow(
  host: HostCompatCatalogHost | undefined
): Record<string, boolean> | undefined {
  const permissions = (
    host?.mcpProfile?.apps as
      | { sandbox?: { permissions?: { allow?: unknown } } }
      | undefined
  )?.sandbox?.permissions;
  const allow = permissions?.allow;
  if (!allow || typeof allow !== "object" || Array.isArray(allow)) {
    return undefined;
  }
  const entries = Object.entries(allow).filter(
    ([, value]) => typeof value === "boolean"
  );
  return Object.fromEntries(entries);
}

/** Fresh copy of a profile (incl. its nested arrays) so callers can't mutate
 * the cache or the shared capability-matrix constants. */
function cloneProfile(p: HostCompatProfile): HostCompatProfile {
  return {
    ...p,
    verifiedAt: p.verifiedAt,
    supportedProtocolVersions: p.supportedProtocolVersions
      ? [...p.supportedProtocolVersions]
      : undefined,
    capabilities: p.capabilities
      ? {
          ...p.capabilities,
          availableDisplayModes: p.capabilities.availableDisplayModes
            ? [...p.capabilities.availableDisplayModes]
            : undefined,
          cspConnectDomains: p.capabilities.cspConnectDomains
            ? { ...p.capabilities.cspConnectDomains }
            : undefined,
          cspResourceDomains: p.capabilities.cspResourceDomains
            ? { ...p.capabilities.cspResourceDomains }
            : undefined,
        }
      : undefined,
    sandboxPermissionAllow: p.sandboxPermissionAllow
      ? { ...p.sandboxPermissionAllow }
      : undefined,
    imageSupport: p.imageSupport
      ? {
          toolImageContent: { ...p.imageSupport.toolImageContent },
          embeddedResourceImages: { ...p.imageSupport.embeddedResourceImages },
          resourceLinkImages: { ...p.imageSupport.resourceLinkImages },
          placement: p.imageSupport.placement,
        }
      : undefined,
  };
}

/**
 * Build host-compat profiles from a catalog document — the derivation half of
 * the data/engine split. Load-bearing semantics:
 *
 *  - `rendersOpenAiApps` comes from the host object's
 *    `mcpProfile.apps.compatRuntime.openaiApps`.
 *  - `rendersWidgets = rendersMcpApps || rendersOpenAiApps`; the capability
 *    matrix applies only when the host renders widgets at all, reading the
 *    matrix from `hostsById[id].mcpProfile.apps.mcpAppsOverrides` and
 *    defaulting to `MCP_APPS_NO_CLAIMS` when the template carries no matrix.
 *
 * Does not mutate or freeze the input catalog.
 */
export function buildHostProfilesFromCatalog(
  catalog: HostCompatCatalog
): HostCompatProfile[] {
  return availableHosts(catalog)
    .map(([id, host]) => {
      const rendersOpenAiApps = templateRendersOpenAiApps(host);
      const rendersWidgets = host.rendersMcpApps || rendersOpenAiApps;
      const templateCapabilities = getTemplateMcpAppsCapabilities(catalog, id);
      const capabilities = rendersWidgets
        ? templateCapabilities ?? MCP_APPS_NO_CLAIMS
        : undefined;
      return {
        id: host.id,
        label: host.label,
        provenance: host.provenance,
        verifiedAt: host.verifiedAt,
        rendersMcpApps: host.rendersMcpApps,
        rendersOpenAiApps,
        supportedProtocolVersions: host.supportedProtocolVersions,
        capabilities,
        sandboxPermissionAllow: getTemplateSandboxPermissionAllow(host),
        imageSupport: host.imageSupport,
      };
    })
    .map(cloneProfile);
}

let cachedProfiles: readonly HostCompatProfile[] | null = null;

/**
 * Build the market-host compat profiles from the bundled fallback catalog.
 * The build runs once (cached); each call returns fresh copies so a caller
 * sorting the array or tweaking a profile can't change later evaluations.
 */
export function buildMarketHostProfiles(): HostCompatProfile[] {
  cachedProfiles ??= buildHostProfilesFromCatalog(bundledHostCompatCatalog());
  return cachedProfiles.map(cloneProfile);
}

export interface EvaluateMarketHostsOptions extends EvaluateAllHostsOptions {
  /**
   * A live-fetched catalog to evaluate against instead of the bundled fallback.
   */
  catalog?: HostCompatCatalog;
}

/**
 * Convenience: evaluate a server against the market-host catalog. Pass
 * `options.catalog` to use a live-fetched backend catalog.
 *
 * Every caller (the platform operation, the client engine, `compat`) gets the
 * tool-result sign-in finding, graded against the same catalog.
 */
export function evaluateMarketHosts(
  toolsData: HostCompatToolsInput | null | undefined,
  options?: EvaluateMarketHostsOptions
): HostCompatEvaluation {
  const { catalog, ...evaluateOptions } = options ?? {};
  const profiles = catalog
    ? buildHostProfilesFromCatalog(catalog)
    : buildMarketHostProfiles();
  const evaluation = evaluateAllHosts(toolsData, profiles, evaluateOptions);
  // `toolsMetadata` wins over a tool's inline `_meta`, as it does for the
  // widget scan.
  const tools = (toolsData?.tools ?? []).map((tool) => {
    const meta = toolsData?.toolsMetadata?.[tool.name];
    return meta ? { ...tool, _meta: meta } : tool;
  });
  return {
    ...evaluation,
    reports: withToolResultAuthChallengeFindings(
      evaluation.reports,
      tools,
      catalog ?? bundledHostCompatCatalog()
    ),
  };
}
