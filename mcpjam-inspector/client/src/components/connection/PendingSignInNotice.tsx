import { usePendingSignIns } from "@/lib/oauth/sign-in-claims";
import {
  showsSignInNotice,
  signInProgressLabel,
} from "@/lib/oauth/sign-in-pending-notice";

export function PendingSignInNotice({ serverName }: { serverName: string }) {
  const pending = usePendingSignIns()(serverName);
  if (!pending || !showsSignInNotice(pending)) return null;
  return (
    <p role="status" className="min-w-0 text-xs text-muted-foreground">
      {signInProgressLabel(pending)}
    </p>
  );
}
