import type { ClaimRefusalDetails } from "@/shared/server-connection-claim-refusal";
import { Button } from "@mcpjam/design-system/button";
import { LockKeyhole, ShieldCheck } from "lucide-react";
import { Shell } from "./HandoffShell";

/**
 * The claim was refused because of WHO is asking — the one failure on this page
 * with something to do about it.
 *
 * Both branches say the link survives, because it does: the backend checks the
 * claimant before it consumes the token, so the same URL still works after
 * signing in or switching accounts. That is the fact the old single message
 * left out, and the reason people treated a recoverable state as a dead end.
 */
export function ClaimRefusal({
  refusal,
  signedInAs,
  busy,
  onSignIn,
  onSwitchAccount,
}: {
  refusal: ClaimRefusalDetails;
  signedInAs: string | null;
  busy: boolean;
  onSignIn: () => void;
  onSwitchAccount: () => void;
}) {
  const owner = refusal.ownerHint;

  if (refusal.reason === "sign-in-required") {
    return (
      <Shell>
        <div className="flex size-12 items-center justify-center rounded-xl border bg-muted text-muted-foreground">
          <LockKeyhole className="size-5" aria-hidden="true" />
        </div>
        <div className="space-y-3">
          <h1 className="text-2xl font-semibold tracking-tight">
            Sign in to finish connecting
          </h1>
          <p className="break-words text-sm text-muted-foreground">
            {owner
              ? `This connection request was created by ${owner}. Sign in to that account to continue.`
              : "This connection request was created by an MCPJam account. Sign in to continue."}
          </p>
        </div>
        <div className="flex gap-3 rounded-lg border bg-muted/50 p-4 text-sm">
          <ShieldCheck
            className="mt-0.5 size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <div className="space-y-1">
            <p className="font-medium">Signing in does not grant server access.</p>
            <p className="text-muted-foreground">
              You’ll review the connection after signing in.
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="contrast"
          disabled={busy}
          className="w-full"
          onClick={onSignIn}
        >
          {busy ? "Opening sign-in…" : "Sign in to MCPJam"}
        </Button>
        <p className="text-center text-xs text-muted-foreground">
          Your connection link is still valid.
        </p>
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="space-y-3">
        <h1 className="text-2xl font-semibold tracking-tight">
          This link belongs to a different account
        </h1>
        <p className="break-words text-sm text-muted-foreground">
          {signedInAs ? (
            <>
              You are signed in as{" "}
              <span className="font-medium text-foreground">{signedInAs}</span>
              .{" "}
            </>
          ) : null}
          {owner
            ? `This connection request was created by ${owner}.`
            : "This connection request was created by a different MCPJam account."}
        </p>
        {/* Named explicitly because the CLI is where these links come from, and
            an agent driving it cannot see which account it is acting as. The
            mismatch is almost always "the browser and the terminal are logged
            into different accounts", and `whoami` is the one command that
            settles it. */}
        <p className="text-sm text-muted-foreground">
          If you started this from the MCPJam CLI, that is the account it is
          logged into. <code className="font-mono text-xs">mcpjam whoami</code>{" "}
          will confirm which.
        </p>
        <p className="text-sm text-muted-foreground">
          This link is still valid. Switch accounts and open it again.
        </p>
      </div>
      <Button
        type="button"
        variant="contrast"
        disabled={busy}
        className="w-full"
        onClick={onSwitchAccount}
      >
        {busy ? "Signing out…" : "Switch account"}
      </Button>
    </Shell>
  );
}
