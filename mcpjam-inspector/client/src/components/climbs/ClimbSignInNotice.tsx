import { useState, type ReactNode } from "react";
import { formatDistanceToNow } from "date-fns";
import { describeError, type NormalizedError } from "@mcpjam/sdk/browser";
import { Button } from "@mcpjam/design-system/button";
import { PreflightNotice } from "@/components/evaluate/preflight-notice";
import { ErrorCard } from "@/components/ui/error-card";
import { buildProjectServerPath, navigateApp } from "@/lib/app-navigation";
import { copyToClipboard } from "@/lib/clipboard";
import { toast } from "@/lib/toast";
import { useServerActionsOptional } from "@/state/server-actions-context";
import type { Blocker } from "./climb-sign-in-api";
import { LineLink } from "./ClimbSignInLine";

/**
 * Sign in to a mock at its hosted address with every scope it declares. The
 * sign-in usually takes the page to MCPJam's consent page and back; the
 * climb's read then shows the new sign-in. Absent outside the app shell.
 */
export function useMockSignIn(mockId: string) {
  const signInToMock = useServerActionsOptional()?.signInToMock;
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const start = async () => {
    if (!signInToMock) return;
    setBusy(true);
    setFailure(null);
    try {
      const result = await signInToMock(mockId);
      if (result.kind === "error" || result.kind === "reauth_required") {
        setFailure(result.error);
      }
    } catch (error) {
      console.warn("[Climb] Mock sign-in failed.", error);
      setFailure("Couldn't start the sign-in to the mock. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return { start: signInToMock ? start : undefined, busy, failure };
}

export type MockSignInAction = ReturnType<typeof useMockSignIn>;

/** "10 minutes ago", with a leading space, or nothing without a time. */
export function ago(at: number | undefined): string {
  return at ? ` ${formatDistanceToNow(at, { addSuffix: true })}` : "";
}

const Mono = ({ children }: { children: ReactNode }) => (
  <span className="font-mono">{children}</span>
);

/** "orders:write", or "orders:read and orders:write". */
function scopeList(scopes: string[]) {
  return scopes.map((scope, index) => (
    <span key={scope}>
      {index === 0 ? null : index === scopes.length - 1 ? " and " : ", "}
      <Mono>{scope}</Mono>
    </span>
  ));
}

function endedSentence(reason: string | undefined, when: string): string {
  switch (reason) {
    case "refresh-refused":
      return `The mock refused to renew your sign-in${when}, so it ended.`;
    case "ended-by-editor":
      return `An editor of the mock ended your sign-in${when}.`;
    case "signed-out":
      return `You ended your sign-in to the mock${when}.`;
    case "revoked":
      return `Your sign-in to the mock was revoked${when}.`;
    case "refresh-reused":
    case "code-reused":
      return `The mock ended your sign-in${when} because an app tried to reuse it. Sign in again.`;
    default:
      return `Your sign-in to the mock ended${when}.`;
  }
}

/** The read failed: an error card in the notices' place. */
export function signInLoadError(error: unknown): NormalizedError {
  return {
    ...describeError(error),
    slug: "climbs/mock-sign-in-unavailable",
    title: "Couldn't load the mock's sign-in",
    oneLine:
      "Targets and rounds still show. Retry, or reload the page if it keeps failing.",
    likelyCauses: [],
    nextSteps: [],
  };
}

export function SignInLoadError({
  error,
  onRetry,
}: {
  error: Error;
  onRetry: () => void;
}) {
  return <ErrorCard error={signInLoadError(error)} onRetry={onRetry} />;
}

/** Rounds can run again after the person signed in from the agent's link. */
export function SignedInFromLink({ onDismiss }: { onDismiss: () => void }) {
  return (
    <div
      role="status"
      className="flex items-center gap-3 rounded-lg border border-border p-3 text-sm"
    >
      <p className="min-w-0 flex-1">
        You're signed in to the mock, so rounds can run. Ask your agent to
        submit the round again.
      </p>
      <Button size="sm" variant="outline" onClick={onDismiss}>
        Dismiss
      </Button>
    </div>
  );
}

/**
 * One reason rounds can't run, in the Set up run sheet's notice, with the
 * action that clears it.
 */
export function ClimbSignInNotice({
  blocker,
  signIn,
  realServerId,
  faultsCommand,
  onOpenDetails,
}: {
  blocker: Blocker;
  signIn: MockSignInAction;
  realServerId: string;
  faultsCommand: string;
  /** Set while the line is hidden: the notice is then the way to Sign-in details. */
  onOpenDetails?: () => void;
}) {
  const details = onOpenDetails ? (
    <>
      {" "}
      <LineLink onClick={onOpenDetails}>Sign-in details</LineLink>
    </>
  ) : null;
  const signInButton = (label: string) =>
    signIn.start ? (
      <Button
        size="sm"
        disabled={signIn.busy}
        autoFocus={blocker.kind === "sign-in" && blocker.fromAgent}
        onClick={() => void signIn.start?.()}
      >
        {label}
      </Button>
    ) : undefined;
  // The real server's page, where its Authorization tab connects or
  // reconnects the account.
  const serverButton = (label: string) => (
    <Button
      size="sm"
      onClick={() => navigateApp(buildProjectServerPath(realServerId))}
    >
      {label}
    </Button>
  );
  const notice = (action: ReactNode, text: ReactNode) => (
    <PreflightNotice className="text-sm" action={action}>
      <p>
        {text}
        {details}
      </p>
    </PreflightNotice>
  );
  switch (blocker.kind) {
    case "sign-in":
      return notice(
        signInButton("Sign in to the mock"),
        blocker.fromAgent
          ? "Your agent's round was refused because you haven't signed in to the mock. No credits were spent. Sign in, then ask your agent to submit the round again."
          : "Sign in to the mock to run rounds.",
      );
    case "ended":
      return notice(
        signInButton("Sign in again"),
        `${endedSentence(blocker.reason, ago(blocker.at))} Rounds can't run until you sign in again.`,
      );
    case "missing-scopes":
      return notice(
        signInButton("Sign in again"),
        <>
          Rounds can't run because your sign-in doesn't grant{" "}
          {scopeList(blocker.scopes)}, which this version of the mock needs.
          Sign in again to grant every scope it declares.
        </>,
      );
    case "account-removed":
      return notice(
        signInButton("Sign in again"),
        blocker.account
          ? `Rounds can't run because your ${blocker.server} account ${blocker.account} was removed. Sign in again to choose another account.`
          : `Rounds can't run because the ${blocker.server} account your sign-in uses was removed. Sign in again to choose another account.`,
      );
    case "account-reconnect":
      return notice(
        serverButton(`Reconnect ${blocker.account}`),
        `Rounds can't run because your ${blocker.server} account ${blocker.account} needs reconnecting. Reconnect it, then ask your agent to submit the round again.`,
      );
    case "no-account":
      return notice(
        serverButton(`Connect ${blocker.server}`),
        `Rounds can't run without an account on ${blocker.server} in this project. Connect one, then sign in to the mock again.`,
      );
    case "fault":
      return notice(
        <Button
          size="sm"
          variant="outline"
          onClick={async () => {
            if (await copyToClipboard(faultsCommand)) {
              toast.success(
                "Command copied. Run it to turn off the mock's faults.",
              );
            } else {
              toast.error(
                "Couldn't copy the command. Ask your agent to turn the fault off.",
              );
            }
          }}
        >
          Copy command
        </Button>,
        <>
          Rounds are refused while the fault <Mono>{blocker.fault}</Mono> is on.
          {blocker.refused
            ? ` It last refused your sign-in from ${blocker.refused.client}${ago(blocker.refused.at)}.`
            : null}{" "}
          Ask your agent to turn it off, or copy the command and run it.
        </>,
      );
  }
}
