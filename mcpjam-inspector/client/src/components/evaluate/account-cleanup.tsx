import type { EvalSuiteRun } from "../evals/types";

type Cleanup = NonNullable<EvalSuiteRun["fixtureCleanup"]>;

function status({ phase, reason, failedAssertions }: Cleanup) {
  switch (phase) {
    case "verified":
      return "Reset verified";
    case "quarantined":
      if (
        reason === "timeout" ||
        failedAssertions?.includes("recovery_deadline")
      )
        return "Account quarantined. The reset timed out.";
      if (failedAssertions?.includes("first_unfinished"))
        return "Account quarantined. Couldn’t verify the first task was reset.";
      if (failedAssertions?.includes("second_unfinished"))
        return "Account quarantined. Couldn’t verify the second task was reset.";
      return "Account quarantined. Couldn’t verify the reset.";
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
