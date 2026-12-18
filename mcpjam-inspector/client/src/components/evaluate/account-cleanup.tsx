import type { EvalSuiteRun } from "../evals/types";

type Cleanup = NonNullable<EvalSuiteRun["fixtureCleanup"]>;

function quarantineReason({ reason, failedAssertions }: Cleanup) {
  if (reason === "timeout" || failedAssertions?.includes("recovery_deadline"))
    return "the account reset timed out";
  if (failedAssertions?.includes("first_unfinished"))
    return "MCPJam couldn’t verify the first task was reset";
  if (failedAssertions?.includes("second_unfinished"))
    return "MCPJam couldn’t verify the second task was reset";
  return "MCPJam couldn’t verify the reset";
}

function status(cleanup: Cleanup) {
  switch (cleanup.phase) {
    case "verified":
      return "Reset verified";
    case "quarantined":
      return `This account is paused because ${quarantineReason(cleanup)}. Ask the project owner to verify the reset before using this account again.`;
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
