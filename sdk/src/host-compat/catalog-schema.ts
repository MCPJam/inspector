import { z } from "zod";
import { HARNESS_IDS, RUNNABLE_HARNESS_IDS } from "../host-config/types.js";
import type { McpAppsCapabilities } from "../host-config/types.js";
import type { SeededHostConfigInput } from "../host-config/templates/index.js";
import { extensionProbeResultsSchema } from "./extension-probe-result.js";

/**
 * Zod schema for the host-compat catalog document + the envelope the backend
 * endpoint (`GET /public/host-catalog`, proxied at `/api/v1/host-catalog`)
 * serves.
 *
 * Forward-compat policy (schema skew: old SDK, newer catalog):
 *  - Unknown object keys are stripped (Zod default) — the backend may add
 *    fields within the current schema version without breaking older SDKs.
 *  - Enum widening is absorbed rather than fatal: unknown display modes are
 *    filtered out; an unknown `provenance` falls back to `assumed` (weakest
 *    trust); an unknown `widgetDisplayModeRequests` reads as unset; an
 *    extension probe row with an unknown level reads as untested, and one
 *    that is otherwise malformed is dropped.
 *  - Skip hosts requiring a newer harness rather than running a default one.
 *  - Anything else unparseable fails the WHOLE parse — callers fall back to
 *    the bundled catalog, never partially apply a fetched one.
 */

/**
 * The catalog document schema version this SDK understands. Additive backend
 * changes stay within this version (Zod strips unknown keys); a breaking
 * change bumps it, and an envelope carrying any other version fails the parse
 * below so the caller falls back to the bundled catalog rather than applying a
 * document it can't correctly interpret.
 */
export const SUPPORTED_CATALOG_SCHEMA_VERSION = 2;

const DISPLAY_MODES = ["inline", "fullscreen", "pip"] as const;

const availableDisplayModesSchema = z.preprocess(
  (value) =>
    Array.isArray(value)
      ? value.filter((mode) =>
          (DISPLAY_MODES as readonly unknown[]).includes(mode)
        )
      : value,
  z.array(z.enum(DISPLAY_MODES)).optional()
);

export const mcpAppsCapabilitiesSchema = z.object({
  availableDisplayModes: availableDisplayModesSchema,
  toolInputPartial: z.boolean().optional(),
  toolCancelled: z.boolean().optional(),
  hostContextChanged: z.boolean().optional(),
  resourceTeardown: z.boolean().optional(),
  toolInfo: z.boolean().optional(),
  openLinks: z.boolean().optional(),
  serverTools: z.boolean().optional(),
  serverResources: z.boolean().optional(),
  serverResourcesList: z.boolean().optional(),
  logging: z.boolean().optional(),
  updateModelContext: z.boolean().optional(),
  contextDelivery: z.boolean().optional(),
  message: z.boolean().optional(),
  messageContent: z
    .object({
      text: z.boolean().optional(),
      image: z.boolean().optional(),
      audio: z.boolean().optional(),
      resource: z.boolean().optional(),
      resourceLink: z.boolean().optional(),
    })
    .optional(),
  sandboxPermissions: z.boolean().optional(),
  cspFrameDomains: z.boolean().optional(),
  cspBaseUriDomains: z.boolean().optional(),
  cspConnectDomains: z
    .object({
      fetch: z.boolean().optional(),
      xhr: z.boolean().optional(),
      websocket: z.boolean().optional(),
    })
    .optional(),
  cspResourceDomains: z
    .object({
      script: z.boolean().optional(),
      stylesheet: z.boolean().optional(),
      image: z.boolean().optional(),
      font: z.boolean().optional(),
      media: z.boolean().optional(),
    })
    .optional(),
  resourceCacheTtl: z.boolean().optional(),
  toolResult: z
    .object({
      structuredContent: z.boolean().optional(),
      content: z
        .object({
          text: z.boolean().optional(),
          image: z.boolean().optional(),
          audio: z.boolean().optional(),
          resource: z.boolean().optional(),
          resourceLink: z.boolean().optional(),
        })
        .optional(),
    })
    .optional(),
  resourcePrefersBorder: z.boolean().optional(),
  downloadFile: z.boolean().optional(),
  requestTeardown: z.boolean().optional(),
  safeAreaInsets: z.boolean().optional(),
  widgetDisplayModeRequests: z
    .enum(["accept", "user-initiated-only", "decline"])
    .optional()
    .catch(undefined),
});

// Compile-time drift guard: this Zod schema is a hand-maintained mirror of
// `McpAppsCapabilities`. Because Zod strips unknown keys, a capability added to
// the type but forgotten here would be silently dropped from live-fetched
// catalogs while the bundled path keeps it. This fails to compile if the key
// sets diverge in either direction — add the field here (or to the type) to fix.
type _SchemaKeys = keyof z.infer<typeof mcpAppsCapabilitiesSchema>;
type _TypeKeys = keyof McpAppsCapabilities;
const _capabilityKeyParity: [
  _TypeKeys extends _SchemaKeys ? true : never,
  _SchemaKeys extends _TypeKeys ? true : never,
] = [true, true];
void _capabilityKeyParity;

const imageSourceSupportSchema = z.object({
  model: z.boolean(),
  ui: z.boolean(),
});

const hostImageSupportSchema = z.object({
  toolImageContent: imageSourceSupportSchema,
  embeddedResourceImages: imageSourceSupportSchema,
  resourceLinkImages: imageSourceSupportSchema,
  placement: z.enum(["none", "collapsed", "inline"]).catch("none"),
});

const documentedCapabilitySchema = z.object({
  status: z.enum(["supported", "unsupported", "limited"]),
  mcpAppsEquivalent: z.string().optional(),
  note: z.string().optional(),
});

const documentedCapabilityGroupSchema = z.record(
  z.string(),
  documentedCapabilitySchema
);

const hostCompatibilityEvidenceSchema = z.object({
  profileLabel: z.string().min(1),
  sourceUrl: z.string().min(1),
  sourceUpdatedAt: z.number(),
  componentBridge: documentedCapabilityGroupSchema,
  toolDescriptorMeta: documentedCapabilityGroupSchema,
  toolAnnotations: documentedCapabilityGroupSchema,
  componentResourceMeta: documentedCapabilityGroupSchema,
  cspProperties: documentedCapabilityGroupSchema,
  hostProvidedToolResultMeta: documentedCapabilityGroupSchema,
  clientProvidedMeta: documentedCapabilityGroupSchema,
  deployment: z.object({
    supportedUiStandards: z.array(z.string()),
    productionAuthentication: z.array(z.string()),
    developmentAuthentication: z.array(z.string()),
    widgetHostPattern: z.string(),
    oauthRedirectUris: z.array(
      z.object({
        surface: z.string(),
        uri: z.string(),
      })
    ),
    entraSsoRedirectUris: z.array(
      z.object({
        surface: z.string(),
        uri: z.string(),
      })
    ),
    minimumAgentsToolkitVersion: z.string(),
    defaultToolDiscovery: z.string(),
    notes: z.array(z.string()),
  }),
});

const hostCatalogMetadataSchema = z.object({
  // Plain string by design — a new host on the backend must not require an
  // SDK release to parse.
  id: z.string().min(1),
  label: z.string().min(1),
  // Includes "observed" — a first-class CompatProvenance value (the strongest
  // trust level), not an unknown future one; leaving it out would silently
  // downgrade an observed host to the weakest "assumed" via `.catch`. `.catch`
  // still absorbs genuinely-unknown future provenances.
  provenance: z
    .enum(["observed", "probe", "vendor-doc", "assumed"])
    .catch("assumed"),
  rendersMcpApps: z.boolean(),
  doubleIframed: z.boolean().optional(),
  unconfirmedTools: z
    .array(z.enum(["webmcp", "apps.appTools.mcpApps", "apps.appTools.webmcp"]))
    .optional(),
  supportedProtocolVersions: z.array(z.string()).optional(),
  mcpSkillsInteractiveSince: z.string().min(1).optional(),
  verifiedAt: z.number().optional(),
  imageSupport: hostImageSupportSchema.optional(),
  compatibilityEvidence: hostCompatibilityEvidenceSchema.optional(),
  // Both themes for a host that resolves its style tokens per theme and sends
  // literals. Declared here because Zod strips unknown keys: without it a
  // live-fetched catalog would lose the pair and only the bundled snapshot
  // would carry it. Each theme is optional — a host with `light-dark(…)`
  // values has nothing to split, and one probed in a single theme must not
  // have the other invented.
  styleVariablesByTheme: z
    .object({
      light: z.record(z.string(), z.string()).optional(),
      dark: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
  // MCP extension probe results (Kestral KES-1314), at most one per extension.
  // Declared for the same reason as above: an undeclared key is stripped. A
  // malformed row is dropped, not fatal (see `extensionProbeResultsSchema`).
  extensionProbeResults: extensionProbeResultsSchema.optional(),
});

const hostConfigMcpProfileSchema = z
  .object({
    profileVersion: z.number().optional(),
    apps: z
      .object({
        blockModelOnlyCalls: z.boolean().optional(),
        mcpAppsOverrides: mcpAppsCapabilitiesSchema.optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();

const hostConfigTemplateSchema = z.object({
  hostStyle: z.string().min(1),
  modelId: z.string(),
  systemPrompt: z.string(),
  temperature: z.number(),
  requireToolApproval: z.boolean(),
  respectToolVisibility: z.boolean(),
  progressiveToolDiscovery: z.boolean().optional(),
  runUnloadedToolCalls: z.boolean().optional(),
  serverIds: z.array(z.string()),
  optionalServerIds: z.array(z.string()),
  builtInToolIds: z.array(z.string()),
  modelVisibleMcpToolResults: z.unknown().optional(),
  mcpToolResultImageRendering: z.unknown().optional(),
  computer: z
    .object({
      kind: z.literal("personal"),
      workdir: z.string().optional(),
    })
    .optional(),
  harness: z.enum(HARNESS_IDS).optional(),
  connectionDefaults: z.object({
    headers: z.record(z.string(), z.string()),
    requestTimeout: z.number(),
  }),
  clientCapabilities: z.record(z.string(), z.unknown()),
  hostContext: z.record(z.string(), z.unknown()),
  hostCapabilitiesOverride: z.record(z.string(), z.unknown()).optional(),
  chatUiOverride: z.record(z.string(), z.unknown()).optional(),
  mcpProfile: hostConfigMcpProfileSchema.optional(),
  serverConnectionOverrides: z
    .record(
      z.string(),
      z.object({
        headersOverride: z.record(z.string(), z.string()).optional(),
        requestTimeoutOverride: z.number().optional(),
        mcpProtocolVersionOverride: z.string().optional(),
      })
    )
    .optional(),
}) as z.ZodType<SeededHostConfigInput>;

const hostCatalogHostSchema = z.intersection(
  hostCatalogMetadataSchema,
  hostConfigTemplateSchema
);

// A pinned config can name a runtime before the catalog can offer it.
const knownHarnesses = new Set<string>(RUNNABLE_HARNESS_IDS);

function requiresUnknownHarness(host: unknown): boolean {
  return (
    typeof host === "object" &&
    host !== null &&
    "harness" in host &&
    typeof host.harness === "string" &&
    host.harness.trim().length > 0 &&
    !knownHarnesses.has(host.harness)
  );
}

export const hostCompatCatalogSchema = z.object({
  hostsById: z.preprocess(
    (hosts) => {
      if (!hosts || typeof hosts !== "object" || Array.isArray(hosts))
        return hosts;
      return Object.fromEntries(
        Object.entries(hosts).filter(
          ([, host]) => !requiresUnknownHarness(host)
        )
      );
    },
    z.record(z.string(), hostCatalogHostSchema)
  ),
});

/** The wire envelope around a catalog document. `source` is annotated by the
 * serving proxy (`live` | `bundled`); absent when hitting Convex directly. */
export const hostCompatCatalogEnvelopeSchema = z.object({
  // Gate on the supported version — a future breaking schema (v2+) fails here
  // and triggers the bundled fallback instead of being misapplied.
  schemaVersion: z.literal(SUPPORTED_CATALOG_SCHEMA_VERSION),
  version: z.number(),
  contentHash: z.string(),
  publishedAt: z.number(),
  catalog: hostCompatCatalogSchema,
  source: z.string().optional(),
});

export type HostCompatCatalogEnvelope = z.infer<
  typeof hostCompatCatalogEnvelopeSchema
>;
