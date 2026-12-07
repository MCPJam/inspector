import { z } from "zod";

import type { EvaluateAllHostsOptions } from "../../host-compat/evaluator.js";
import { mcpAppsCapabilitiesSchema } from "../../host-compat/catalog-schema.js";
import type {
  HostCompatTool,
  HostCompatToolsInput,
} from "../../host-compat/server-requirements.js";
import type {
  ConnectionFacts,
  HostCompatProfile,
  HostImageSupport,
  ServerRequirements,
} from "../../host-compat/types.js";
import { HostCompatBridge } from "../../host-compat/ui-detection.js";
import type { WidgetUsage } from "../../host-compat/widget-scan.js";
import { type Expect, type KeysCovered } from "./common.js";

const record = z.record(z.string(), z.unknown());
const names = z.array(z.string());

/**
 * A tool as `list_tools` returns it. Only `name`, `_meta` and
 * `securitySchemes` are read, so the rest of a listed tool passes as it is.
 */
const toolShape = {
  name: z.string(),
  _meta: record.optional(),
  securitySchemes: z.unknown().optional(),
};
const tool = z.object(toolShape).loose().meta({ id: "HostCompatTool" });

const toolsInput = z
  .object({
    tools: z.array(tool),
    /** Each tool's `_meta` by tool name; wins over the tool's own `_meta`. */
    toolsMetadata: z.record(z.string(), record).optional(),
  })
  .strict()
  .meta({ id: "HostCompatToolsInput" });

type _ToolKeys = Expect<KeysCovered<typeof toolShape, HostCompatTool, never>>;
type _ToolsInputKeys = Expect<
  KeysCovered<z.infer<typeof toolsInput>, HostCompatToolsInput, never>
>;

/** Each capability a widget uses, mapped to the tools whose widgets use it. */
const widgetUsage = z
  .object({
    serverTools: names.optional(),
    serverResources: names.optional(),
    openLinks: names.optional(),
    downloadFile: names.optional(),
    updateModelContext: names.optional(),
    message: names.optional(),
    logging: names.optional(),
    sandboxPermissions: names.optional(),
    cspFrameDomains: names.optional(),
    sandboxPermissionNames: names.optional(),
    sandboxPermissionTools: z.record(z.string(), names).optional(),
  })
  .strict()
  .meta({ id: "WidgetUsage" });

type _UsageKeys = Expect<
  KeysCovered<z.infer<typeof widgetUsage>, WidgetUsage, never>
>;

const connectionFacts = z
  .object({ protocolVersion: z.string().optional() })
  .strict()
  .meta({ id: "ConnectionFacts" });

type _FactsKeys = Expect<
  KeysCovered<z.infer<typeof connectionFacts>, ConnectionFacts, never>
>;

const requirements = z
  .object({
    widgets: z
      .object({ mcpAppsOnly: names, openaiAppsOnly: names, dual: names })
      .strict(),
    appOnlyWidgets: names,
    hasWidgets: z.boolean(),
    widgetUsage: widgetUsage.optional(),
    connectionFacts: connectionFacts.optional(),
    unknownDimensions: names,
  })
  .strict()
  .meta({ id: "ServerRequirements" });

type _RequirementsKeys = Expect<
  KeysCovered<z.infer<typeof requirements>, ServerRequirements, never>
>;

const imageSource = z.object({ model: z.boolean(), ui: z.boolean() }).strict();
const imageSupport = z
  .object({
    toolImageContent: imageSource,
    embeddedResourceImages: imageSource,
    resourceLinkImages: imageSource,
    placement: z.enum(["none", "collapsed", "inline"]),
  })
  .strict();

type _ImageKeys = Expect<
  KeysCovered<z.infer<typeof imageSupport>, HostImageSupport, never>
>;

/** What a host supports. `capabilities` is the engine's catalog schema. */
const profile = z
  .object({
    id: z.string(),
    label: z.string(),
    provenance: z.enum(["observed", "vendor-doc", "probe", "assumed"]),
    verifiedAt: z.number().optional(),
    rendersMcpApps: z.boolean(),
    rendersOpenAiApps: z.boolean(),
    supportedProtocolVersions: names.optional(),
    capabilities: mcpAppsCapabilitiesSchema
      .meta({ id: "McpAppsCapabilities" })
      .optional(),
    sandboxPermissionAllow: z.record(z.string(), z.boolean()).optional(),
    imageSupport: imageSupport.optional(),
  })
  .strict()
  .meta({ id: "HostCompatProfile" });

type _ProfileKeys = Expect<
  KeysCovered<z.infer<typeof profile>, HostCompatProfile, never>
>;

const evaluateOptions = z
  .object({
    widgetUsage: widgetUsage.optional(),
    connectionFacts: connectionFacts.optional(),
    /** The tools list may be incomplete, so no host reads `works`. */
    toolsTruncated: z.boolean().optional(),
  })
  .strict()
  .meta({ id: "EvaluateAllHostsOptions" });

type _EvaluateKeys = Expect<
  KeysCovered<z.infer<typeof evaluateOptions>, EvaluateAllHostsOptions, never>
>;

export type HostCompatDriftChecks = [
  _ToolKeys,
  _ToolsInputKeys,
  _UsageKeys,
  _FactsKeys,
  _RequirementsKeys,
  _ImageKeys,
  _ProfileKeys,
  _EvaluateKeys,
];

const bridge = z.enum(HostCompatBridge);

export const hostCompatMethods = {
  "functions.deriveServerRequirements": {
    params: z
      .object({
        toolsData: toolsInput.nullable().optional(),
        widgetUsage: widgetUsage.optional(),
        connectionFacts: connectionFacts.optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  "functions.evaluateHostCompat": {
    params: z.object({ requirements, profile }).strict(),
    result: z.unknown(),
  },
  "functions.evaluateAllHosts": {
    params: z
      .object({
        toolsData: toolsInput.nullable().optional(),
        profiles: z.array(profile),
        options: evaluateOptions.optional(),
      })
      .strict(),
    result: z.unknown(),
  },
  /** The capabilities a widget's HTML uses, in the engine's pattern order. */
  "functions.scanWidgetSource": {
    params: z.object({ source: z.string() }).strict(),
    result: z.array(z.string()),
  },
  /** The capabilities a widget's `_meta.ui` declares (CSP frame domains, permissions). */
  "functions.scanWidgetMeta": {
    params: z.object({ meta: z.unknown().optional() }).strict(),
    result: z.array(z.string()),
  },
  "functions.detectHostCompatBridgeFromMeta": {
    params: z.object({ toolMeta: record.optional() }).strict(),
    result: bridge.nullable(),
  },
};
