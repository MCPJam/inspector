import type { resolvePluginExtensions } from "@mcpjam/sdk/host-config/internal";
import {
  sharedInterfaceAppsEnabled,
  sharedInterfaceEnabled,
} from "../../utils/shared-client-rollout.js";
import { workspacePresentationHostConfig } from "../../../shared/unattended-workspace.js";
import { harnessOfHostConfig } from "./harness-admission.js";

/**
 * Whether an eval connection takes OpenAI forms. Only where MCPJam answers
 * every question itself, on a client without a harness, and behind the client
 * workspace rollout. The client's own Forms setting decides the rest
 * (`answeredPluginForms`), so a client whose style leaves Forms off is
 * unchanged.
 */
export async function evalPluginForms(
  trustedBearer: string,
  base: Record<string, unknown> | null | undefined,
  override?: Record<string, unknown>,
): Promise<{ host: Parameters<typeof resolvePluginExtensions>[0] } | undefined> {
  const host = override ? workspacePresentationHostConfig(base, override) : base;
  if (harnessOfHostConfig(host)) return undefined;
  const [shared, apps] = await Promise.all([
    sharedInterfaceEnabled(trustedBearer),
    sharedInterfaceAppsEnabled(trustedBearer),
  ]);
  return shared && apps
    ? { host: (host ?? null) as Parameters<typeof resolvePluginExtensions>[0] }
    : undefined;
}
