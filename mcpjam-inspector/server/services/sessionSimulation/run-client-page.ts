/**
 * Whether a swarm run draws the client page (HARN-266), and how a session on
 * it presents its client.
 *
 * The client page builds on KES-1060's shared client interface, so a run
 * draws it only where `client-page-swarms` and `shared-client-interface` are
 * both on for its launcher. Both are read once, before the run exists: the
 * run records the page as `client-page:<version>`, and none of its sessions
 * can draw another page, as reading them per session could. A read with no
 * answer is off. A real client harness or a web client keeps its vendor's own
 * client whatever the switch says.
 *
 * A session on the client page presents its client as the Playground does,
 * through `resolveClientPresentation`: what its connections advertise, the
 * profile and host context its Apps get, and the tools its model may have.
 * The run's snapshot pins no saved host context, so its Apps get what the
 * resolver gives a client that saved none.
 */
import { CLIENT_PAGE_VERSION, type ClientPageStamp } from "../../../shared/client-page-version";
import { admitModelTools } from "../../../shared/client-presentation/model-tools";
import { resolveClientPresentation } from "../../../shared/client-presentation/resolve";
import type { ClientPageClient } from "../../utils/browser-harness/client-page-run";
import { HARNESS_CLIENT_PAGE_BUNDLE_HASH } from "../../utils/browser-harness/HarnessPageBundle.generated";
import { clientPageSwarmsEnabled, sharedInterfaceEnabled } from "../../utils/shared-client-rollout.js";
import { createJourneyRun, type PinnedHostExecutionSpec } from "../swarm-agent.js";

/** Whether a run its launcher starts with `bearer` draws the client page. */
export async function readClientPageSwitch(bearer: string): Promise<boolean> {
  const authorization = `Bearer ${bearer}`;
  return (await clientPageSwarmsEnabled(authorization)) && (await sharedInterfaceEnabled(authorization));
}

/** Creates the run on the page its switch picks, which its runner then draws. */
export async function createJourneyRunOnItsPage(
  convexHttpUrl: string,
  bearer: string,
  args: Parameters<typeof createJourneyRun>[2],
) {
  const clientPage = await readClientPageSwitch(bearer);
  const created = await createJourneyRun(convexHttpUrl, bearer, { ...args, clientPage });
  return { ...created, clientPage };
}

/** Whether a target of a run on the client page draws it: a vendor's client draws its own page. */
export function drawsClientPage(target: Pick<PinnedHostExecutionSpec, "harness" | "agentLoop">): boolean {
  return (target.agentLoop ?? target.harness) === undefined;
}

/** How a session on the client page presents its client, and what each of its turns records. */
export interface RunClientPage {
  /** What the session's MCP connections advertise in `initialize`; absent, the SDK's defaults. */
  mcpCapabilities: Record<string, unknown> | undefined;
  /** The client the page's Apps see. */
  client: ClientPageClient;
  stamp: ClientPageStamp;
  /** The tools the swarm surface lets the model have, which keep the run's own tools. */
  admitTools<T>(tools: Record<string, T>): Record<string, T>;
}

/** How a session of `target` on the client page presents its client. */
export function runClientPage(target: PinnedHostExecutionSpec): RunClientPage {
  const { mcpCapabilities, hostContext, modelTools } = resolveClientPresentation(target, "swarms");
  return {
    mcpCapabilities,
    client: { ...(target.mcpProfile ? { mcpProfile: target.mcpProfile } : {}), hostContext },
    stamp: { version: CLIENT_PAGE_VERSION, bundle: HARNESS_CLIENT_PAGE_BUNDLE_HASH },
    admitTools: (tools) => admitModelTools(tools, modelTools).tools,
  };
}
