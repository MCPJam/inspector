import { reportRouteFailure } from "../route-error-report.js";

const CHECK_INTERVAL_MS = 2_000;

/** Observe lease revocation on the replica running the upstream tool call. */
export function watchProxyTurn(checkTurn: () => Promise<Response | undefined>) {
  const controller = new AbortController();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;

  function schedule() {
    timer = setTimeout(async () => {
      try {
        const response = await checkTurn();
        if (!stopped && response?.status === 401) {
          controller.abort(new Error("The harness turn is no longer active."));
        }
      } catch (error) {
        reportRouteFailure("Could not check the running proxy turn.", error, {
          source: "harness.mcp.proxy_turn_liveness",
          hop: "mcpjam_internal",
        });
      } finally {
        // A transient authority failure does not establish that Stop won.
        if (!stopped && !controller.signal.aborted) schedule();
      }
    }, CHECK_INTERVAL_MS);
    timer.unref?.();
  }

  schedule();
  return {
    signal: controller.signal,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
