/**
 * A local harness turn for a process with no Inspector server and no MCPJam
 * backend session behind it: `mcpjam test` on the app's eval engine
 * (`@mcpjam/inspector/eval-engine`).
 *
 * The eval runner's harness path assumes a signed-in Inspector. It registers
 * an instance key, mints model leases through the backend's broker, keeps
 * each lane's session state and asks for the run's evidence decision there.
 * A headless run has none of that, and the backend must hold nothing from it.
 * So, for the run this context is entered for, and only it:
 *
 *   - the member is the CLI login's subject. The owner authorized this
 *     machine, project and harness once, with the Playground's setup, and
 *     this run reads that authorization (`authorizations.json`). It never
 *     writes it;
 *   - model calls go through the caller's `modelFetch`, on the project lease
 *     `mcpjam test` already holds (`/model-leases`), behind the same
 *     loopback gateway and capability a signed-in turn uses;
 *   - session state lives in this process (`headless-session-state.ts`), so
 *     a case's later prompts resume its session as they do in the app;
 *   - evidence capture is off: the iteration is graded on the harness's own
 *     narration, as a run with capture off is in the app.
 *
 * The context is carried by `AsyncLocalStorage`, because the turn it changes
 * runs several modules deep (runner, hosted driver, harness turn, local
 * turn), and every point that would reach the backend reads it where it is.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import {
  canonicalLocalHarnessUserId,
  type LocalHarnessActor,
} from "./acting-user.js";
import { createHeadlessSessionState } from "./headless-session-state.js";

export type HeadlessLocalHarnessRun = {
  projectId: string;
  /** The AuthKit `sub` of the CLI login the run is metered to. */
  subject: string;
  /** The member's email, for the rollout's person properties. */
  email?: string;
  /**
   * Sends one model request on the caller's project lease. `path` is the
   * provider path (`/v1/messages`, `/v1/responses`); the caller adds the
   * proxy's origin and the lease.
   */
  modelFetch: (path: string, init: RequestInit) => Promise<Response>;
};

type HeadlessContext = HeadlessLocalHarnessRun & {
  parkOwner: symbol;
  actor: LocalHarnessActor;
  sessions: ReturnType<typeof createHeadlessSessionState>;
};

const storage = new AsyncLocalStorage<HeadlessContext>();

/** Runs `work` as a headless local harness run; outside it, nothing changes. */
export function runAsHeadlessLocalHarness<T>(
  run: HeadlessLocalHarnessRun,
  work: () => Promise<T>,
): Promise<T> {
  if (!run.subject) {
    throw new Error("A local harness run needs a signed-in member.");
  }
  return storage.run(
    {
      ...run,
      parkOwner: Symbol(),
      actor: {
        credential: "authkit",
        subject: run.subject,
        userId: canonicalLocalHarnessUserId(run.subject),
      },
      sessions: createHeadlessSessionState(),
    },
    work,
  );
}

/** The headless run this call belongs to, if any. */
export function headlessLocalHarness(): HeadlessContext | undefined {
  return storage.getStore();
}
