import { Button } from "@mcpjam/design-system/button";
import {
  cancelAndRetrySignIn,
  usePendingSignIns,
} from "@/lib/oauth/sign-in-claims";
import {
  CANCEL_AND_RETRY_LABEL,
  signInProgressLabel,
} from "@/lib/oauth/sign-in-pending-notice";

/** The sign-in a server is waiting on, and the way to start it over. */
export function PendingSignInNotice({
  serverName,
  showServerName = false,
  showProgress = true,
}: {
  serverName: string;
  /** Where several servers can be waiting at once. */
  showServerName?: boolean;
  /** Off where the surface already shows the progress. */
  showProgress?: boolean;
}) {
  const pending = usePendingSignIns()(serverName);
  if (pending?.phase !== "browser" && pending?.phase !== "finishing")
    return null;
  const canRetry = pending.phase === "browser";
  if (!showProgress && !canRetry) return null;
  return (
    <div className="flex items-center justify-between gap-2">
      {showProgress ? (
        <p role="status" className="min-w-0 text-xs text-muted-foreground">
          {showServerName ? (
            <span className="block truncate text-foreground">{serverName}</span>
          ) : null}
          {signInProgressLabel(pending)}
        </p>
      ) : null}
      {canRetry ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          aria-label={`${CANCEL_AND_RETRY_LABEL} sign-in for ${serverName}`}
          onClick={() => cancelAndRetrySignIn(serverName)}
        >
          {CANCEL_AND_RETRY_LABEL}
        </Button>
      ) : null}
    </div>
  );
}
