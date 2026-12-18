import { z } from "zod";

const profileSchema = z.object({
  apps: z.object({
    mcpAppsOverrides: z.object({
      updateModelContext: z.boolean().optional(),
      contextDelivery: z.boolean().optional(),
    }).optional(),
  }).optional(),
});

/** Acceptance is enforced by the bridge. Recheck explicit opt-outs at send
 * time in case a saved client changed after a widget queued its update. */
export function shouldDeliverModelContext(profile: unknown): boolean {
  if (profile == null) return true;
  const parsed = profileSchema.safeParse(profile);
  if (!parsed.success) return false;
  const caps = parsed.data.apps?.mcpAppsOverrides;
  return caps?.updateModelContext !== false && caps?.contextDelivery !== false;
}
