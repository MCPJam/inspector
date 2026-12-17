import { z } from "zod";
import { resolveBuiltInHostCapabilities } from "./host-style-capabilities";

const configSchema = z.object({
  hostStyle: z.string(),
  hostCapabilitiesOverride: z.record(z.string(), z.unknown()).optional(),
  mcpProfile: z
    .object({
      apps: z
        .object({
          blockModelOnlyCalls: z.boolean().optional(),
          mcpAppsOverrides: z
            .object({
              serverResources: z.boolean().optional(),
              serverTools: z.boolean().optional(),
            })
            .optional(),
        })
        .optional(),
    })
    .optional(),
});

/** Use the same resource declaration as the renderer; malformed profiles fail closed. */
function appCapabilityEnabled(
  config: unknown,
  capability: "serverResources" | "serverTools",
): boolean {
  const parsed = configSchema.safeParse(config);
  return (
    parsed.success &&
    !!resolveBuiltInHostCapabilities({
      hostStyle: parsed.data.hostStyle,
      profile: parsed.data.mcpProfile,
      hostCapabilitiesOverride: parsed.data.hostCapabilitiesOverride,
    })[capability]
  );
}

/** Only a saved host setting may relax widget tool visibility. */
export function blocksModelOnlyCalls(config: unknown): boolean {
  const parsed = configSchema.safeParse(config);
  return !parsed.success || parsed.data.mcpProfile?.apps?.blockModelOnlyCalls !== false;
}

export const appResourcesEnabled = (config: unknown) =>
  appCapabilityEnabled(config, "serverResources");
export const appToolsEnabled = (config: unknown) =>
  appCapabilityEnabled(config, "serverTools");
