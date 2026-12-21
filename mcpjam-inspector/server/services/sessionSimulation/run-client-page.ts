/**
 * Whether a run draws the client page (HARN-266), and how a session on it
 * presents its client.
 *
 * The client page builds on KES-1060's shared client interface, so a run
 * draws it only where its surface's switch (`client-page-swarms`,
 * `client-page-evals`) and `shared-client-interface` are both on for its
 * launcher. Both are read once, before the run exists: the run records the
 * page as `client-page:<version>`, and none of its sessions can draw another
 * page, as reading them per session could. A read with no answer is off. A
 * real client harness or a web client keeps its vendor's own client whatever
 * the switch says.
 *
 * A session on the client page presents its client as the Playground does,
 * through `resolveClientPresentation`: what its connections advertise, the
 * profile and host context its Apps get, and the tools its model may have.
 * A swarm run's snapshot pins no saved host context, so its Apps get what the
 * resolver gives a client that saved none.
 */
import type { HostConfigMcpProfileV1 } from "@mcpjam/sdk/host-config/internal";
import { CLIENT_PAGE_VERSION, type ClientPageStamp } from "../../../shared/client-page-version";
import { admitModelTools } from "../../../shared/client-presentation/model-tools";
import { resolveClientPresentation, type PresentedClient } from "../../../shared/client-presentation/resolve";
import type { ClientPageClient } from "../../utils/browser-harness/client-page-run";
import { HARNESS_CLIENT_PAGE_BUNDLE_HASH } from "../../utils/browser-harness/HarnessPageBundle.generated";
import { clientPageEvalsEnabled, clientPageSwarmsEnabled, sharedInterfaceEnabled } from "../../utils/shared-client-rollout.js";
import { createJourneyRun } from "../swarm-agent.js";

/** The runs that draw the client page, each behind its own switch. */
export type ClientPageRunSurface = "swarms" | "evals";

/** Whether a `surface` run its launcher starts with `bearer` draws the client page. */
export async function readClientPageSwitch(bearer: string, surface: ClientPageRunSurface): Promise<boolean> {
  const authorization = `Bearer ${bearer}`;
  const pageSwitch = surface === "evals" ? clientPageEvalsEnabled : clientPageSwarmsEnabled;
  return (await pageSwitch(authorization)) && (await sharedInterfaceEnabled(authorization));
}

/** Creates the run on the page its switch picks, which its runner then draws. */
export async function createJourneyRunOnItsPage(
  convexHttpUrl: string,
  bearer: string,
  args: Parameters<typeof createJourneyRun>[2],
) {
  const clientPage = await readClientPageSwitch(bearer, "swarms");
  const created = await createJourneyRun(convexHttpUrl, bearer, { ...args, clientPage });
  return { ...created, clientPage };
}

/** Whether a client of a run on the client page draws it: a vendor's client draws its own page. */
export function drawsClientPage(target: { harness?: unknown; agentLoop?: unknown }): boolean {
  return (target.agentLoop ?? target.harness) === undefined;
}

/** How a session on the client page presents its client, and what each of its turns records. */
export interface RunClientPage {
  /** What the session's MCP connections advertise in `initialize`; absent, the SDK's defaults. */
  mcpCapabilities: Record<string, unknown> | undefined;
  /** The client the page's Apps see. */
  client: ClientPageClient;
  stamp: ClientPageStamp;
  /** The tools the run's surface lets the model have, which keep the run's own tools. */
  admitTools<T>(tools: Record<string, T>): Record<string, T>;
}

/** How a session of `target` on the client page presents its client on `surface`. */
export function runClientPage(target: PresentedClient, surface: ClientPageRunSurface): RunClientPage {
  const { mcpCapabilities, hostContext, modelTools } = resolveClientPresentation(target, surface);
  return {
    mcpCapabilities,
    client: { ...(isProfileV1(target.mcpProfile) ? { mcpProfile: target.mcpProfile } : {}), hostContext },
    stamp: { version: CLIENT_PAGE_VERSION, bundle: HARNESS_CLIENT_PAGE_BUNDLE_HASH },
    admitTools: (tools) => admitModelTools(tools, modelTools).tools,
  };
}

/**
 * Whether the client's saved profile is one the page's renderer reads what it
 * advertises to Apps from: every saved client's profile is version 1, and one
 * of any other version isn't one the page can read.
 */
function isProfileV1(profile: unknown): profile is HostConfigMcpProfileV1 {
  return typeof profile === "object" && profile !== null && "profileVersion" in profile && profile.profileVersion === 1;
}
