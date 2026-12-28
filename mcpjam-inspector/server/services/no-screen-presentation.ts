/**
 * How a session's client presents itself on the surfaces with no screen, the
 * v1 API and events (HARN-266), behind `client-presentation-api`.
 *
 * Off, or with no answer, each surface keeps today's connection: the API
 * advertises the SDK's defaults whatever the client saved, and events
 * advertise the client's saved set, reading `{}` as the SDK's defaults. On,
 * both present the client as the Playground does, through
 * `resolveClientPresentation`: the client's own set, where `{}` advertises
 * nothing, and the model-tool policy that keeps Playground-only tools from
 * their model.
 */
import {
  resolveClientPresentation,
  type PresentedClient,
} from "@/shared/client-presentation/resolve";
import {
  admitModelTools,
  type ModelToolPolicy,
} from "@/shared/client-presentation/model-tools";
import { logger } from "../utils/logger.js";
import { clientPresentationApiEnabled } from "../utils/shared-client-rollout.js";
import { installedFormClientCapabilities } from "./plugin-host/owned-legacy.js";

export type NoScreenSurface = "api" | "events";

export interface NoScreenPresentation {
  /**
   * What the connection advertises in `initialize`. Absent when the client
   * declares none, so the connection keeps the SDK's defaults.
   */
  clientCapabilities: Record<string, unknown> | undefined;
  modelTools: ModelToolPolicy;
}

/**
 * Whether one API turn or event run presents its client, read once. Neither
 * surface has a place the backend keeps such a flag, so the line logged here,
 * with `context` naming the turn or run, is its record.
 */
export async function presentsClient(
  surface: NoScreenSurface,
  trustedBearer: string,
  context: Record<string, string | undefined>,
): Promise<boolean> {
  const enabled = await clientPresentationApiEnabled(trustedBearer);
  if (enabled) {
    logger.info("[client-presentation] presenting the session's client", {
      surface,
      ...context,
    });
  }
  return enabled;
}

export function noScreenPresentation(
  surface: NoScreenSurface,
  client: PresentedClient | null | undefined,
): NoScreenPresentation {
  const { mcpCapabilities, modelTools } = resolveClientPresentation(
    client,
    surface,
  );
  return {
    // Nothing on these surfaces answers an OpenAI form, so its claims are
    // withheld, as a Playground turn that installs no form handler withholds
    // them. The SDK withholds `elicitation` itself where nothing answers it.
    clientCapabilities: installedFormClientCapabilities(
      mcpCapabilities,
      { mrtr: false },
      false,
    ),
    modelTools,
  };
}

/** The tools `presentation` lets the model have; all of `tools` with the flag off. */
export function admitPresentedTools<T>(
  presentation: NoScreenPresentation | undefined,
  tools: Record<string, T>,
): Record<string, T>;
export function admitPresentedTools<T>(
  presentation: NoScreenPresentation | undefined,
  tools: Record<string, T> | undefined,
): Record<string, T> | undefined;
export function admitPresentedTools<T>(
  presentation: NoScreenPresentation | undefined,
  tools: Record<string, T> | undefined,
): Record<string, T> | undefined {
  return presentation && tools
    ? admitModelTools(tools, presentation.modelTools).tools
    : tools;
}
