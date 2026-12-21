/**
 * Eval runs on the client page (HARN-266 PR 12), behind `client-page-evals`:
 * the page, presentation and record swarm runs take (`run-client-page.ts`).
 *
 * The switch is read once, as a run starts. A suite run reads it before
 * `startTestSuiteRun`, so the run records `client-page:<version>` among its
 * `runnerCapabilities`; a quick run, which has no run row, and a run on this
 * machine read it as they start. A read with no answer is off, and off, an
 * eval run keeps today's page and records nothing new.
 *
 * Each iteration on the client page records the page beside `engineVersion`:
 * in its metadata, and from there on each of its turn traces.
 */
import { workspacePresentationHostConfig } from "../../../shared/unattended-workspace";
import { rolloutAnswerWithoutPostHog } from "../../utils/feature-flag-source.js";
import { sharedInterfaceAppsEnabled } from "../../utils/shared-client-rollout.js";
import {
  drawsClientPage,
  readClientPageSwitch,
  runClientPage,
  type RunClientPage,
} from "../sessionSimulation/run-client-page.js";
import { startSuiteRunWithRecorder } from "./recorder.js";

/** Whether an eval run its launcher starts with `bearer` draws the client page. */
export function readEvalClientPageSwitch(bearer: string): Promise<boolean> {
  return readClientPageSwitch(bearer, "evals");
}

/** Starts a suite run on the page its switch picks, which its runner then draws. */
export async function startSuiteRunOnItsPage(
  bearer: string,
  args: Parameters<typeof startSuiteRunWithRecorder>[0],
) {
  const clientPage = await readEvalClientPageSwitch(bearer);
  // Off, the launch sends exactly what it sent before the switch.
  const started = await startSuiteRunWithRecorder(clientPage ? { ...args, clientPage } : args);
  return { ...started, clientPage };
}

/**
 * A run on this machine (`mcpjam test`) names no member, so PostHog has no one
 * to ask about: only a flag file (`MCPJAM_FEATURE_FLAGS_FILE` or
 * `MCPJAM_FEATURE_FLAGS`) turns its client page on, as for a capability
 * connector's web clients (`web-clients/endpoint-auth.ts`).
 */
export function readLocalEvalClientPageSwitch(): boolean {
  return flagFileTurnsOn("client-page-evals") && flagFileTurnsOn("shared-client-interface");
}

/**
 * Whether an iteration on the client page shows its Apps' parts
 * (`plugin-extensions-enabled`), read as each iteration starts, as a swarm
 * session reads it. A run on this machine names no member, so its bearer is
 * empty, and the flag file answers for it, as it answered its switch.
 */
export async function clientPageAppsEnabled(bearer: string): Promise<boolean> {
  return bearer ? sharedInterfaceAppsEnabled(bearer) : flagFileTurnsOn("plugin-extensions-enabled");
}

function flagFileTurnsOn(flag: string): boolean {
  return rolloutAnswerWithoutPostHog(flag) === true;
}

/**
 * How an eval iteration presents its client on the client page. Its client
 * is the run's host config with the case's override over it, as the run page
 * draws it. Absent off the switch, and for a client that a real harness or a
 * web client runs, which keeps its vendor's own page.
 */
export function evalIterationClientPage(args: {
  clientPage?: boolean;
  suiteHostConfig?: Record<string, unknown> | null;
  test: { hostConfigOverride?: Record<string, unknown> };
}): RunClientPage | undefined {
  if (args.clientPage !== true) return undefined;
  const client = workspacePresentationHostConfig(args.suiteHostConfig, args.test.hostConfigOverride);
  return drawsClientPage(client) ? runClientPage(client, "evals") : undefined;
}
