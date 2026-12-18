import type { EvalSuiteRun } from "../evals/types";

type Cleanup = NonNullable<EvalSuiteRun["fixtureCleanup"]>;

function pausedAccountMessage({ reason, failedAssertions }: Cleanup) {
  if (reason === "timeout" || failedAssertions?.includes("recovery_deadline"))
    return "This account is paused because the account reset timed out. Ask the project owner to verify that both tasks are back in their original unfinished state before using this account again.";
  const reasonText = failedAssertions?.includes("first_unfinished")
    ? "MCPJam couldn’t verify the first task was reset"
    : failedAssertions?.includes("second_unfinished")
      ? "MCPJam couldn’t verify the second task was reset"
      : "MCPJam couldn’t verify the reset";
  return `This account is paused because ${reasonText}. Ask the project owner to verify that both tasks are back in their original unfinished state before using this account again.`;
}

function status(cleanup: Cleanup) {
  switch (cleanup.phase) {
    case "verified":
      return "Reset verified";
    case "quarantined":
      return pausedAccountMessage(cleanup);
    case "verifying":
      return "Checking reset…";
    case "restoring":
      return "Restoring account…";
    default:
      return "Reset pending";
  }
}

export function AccountCleanup({ cleanup }: { cleanup: Cleanup }) {
  return (
    <p role="status" className="text-sm">
      <span className="text-muted-foreground">Cleanup: </span>
      {status(cleanup)}
    </p>
  );
}
