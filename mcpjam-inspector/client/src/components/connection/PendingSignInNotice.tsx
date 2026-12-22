import { Loader2 } from "lucide-react";
import {
  showSignInDialog,
  usePendingSignIns,
} from "@/lib/oauth/sign-in-claims";
import {
  showsSignInNotice,
  signInProgressLabel,
} from "@/lib/oauth/sign-in-pending-notice";

export function PendingSignInNotice({
  serverName,
  showServerName = false,
}: {
  serverName: string;
  showServerName?: boolean;
}) {
  const pending = usePendingSignIns()(serverName);
  if (!pending || !showsSignInNotice(pending)) return null;
  const label = signInProgressLabel(pending);
  return (
    <div role="status" className="min-w-0 text-xs text-muted-foreground">
      {showServerName && (
        <span className="block truncate text-foreground">{serverName}</span>
      )}
      {pending.phase === "browser" ? (
        <button
          type="button"
          aria-label={`Show sign-in for ${serverName}`}
          aria-haspopup="dialog"
          className="inline-flex items-center gap-1.5 rounded-sm underline decoration-dotted underline-offset-4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => showSignInDialog(serverName)}
        >
          <Loader2 aria-hidden className="size-3 animate-spin text-warning" />
          {label}
        </button>
      ) : (
        label
      )}
    </div>
  );
}
