import { useState, type ReactNode } from "react";
import { useMutation } from "convex/react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@mcpjam/design-system/alert-dialog";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { AccountName } from "@/components/evaluate/suite-runs-as";
import { NeedsReconnectTag } from "@/components/evals/suite-accounts-row";
import { toast } from "@/lib/toast";
import {
  clientName,
  endMockSignIn,
  expireMockSignIn,
  type MockSignInRow,
  type MockSignIns,
  type YourMockSignIn,
} from "./climb-sign-in-api";
import { ago, endedSentence, type MockSignInAction } from "./ClimbSignInNotice";

const Dot = () => <span aria-hidden>·</span>;
const Mono = ({ children }: { children: ReactNode }) => (
  <span className="font-mono">{children}</span>
);

function SignInRow({
  row,
  canEndOthers,
  refreshTokens,
  signIn,
  onExpire,
  onEnd,
}: {
  row: MockSignInRow;
  canEndOthers: boolean;
  refreshTokens: boolean;
  signIn: MockSignInAction;
  onExpire: (row: MockSignInRow) => void;
  onEnd: (row: MockSignInRow) => void;
}) {
  const { identity, realAccount: account, lastRefusal: refused } = row;
  const ended = row.endedAt !== undefined;
  // Without refresh tokens, an expired token leaves the sign-in live but
  // unusable, so your runs row offers a new sign-in even before it ends.
  const canSignInAgain =
    row.mine && row.runSignIn && (ended || !refreshTokens);
  return (
    <li className="space-y-2 py-3">
      <div className="min-w-0 space-y-1">
        <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
          {clientName(row)}
          {row.runSignIn ? (
            <Badge variant="outline">Used by rounds</Badge>
          ) : null}
        </p>
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
          <span>Signed in by {row.mine ? "you" : row.person.name} as</span>
          <AccountName
            name={identity.name ?? identity.email ?? identity.subject}
          />
          {account ? (
            <>
              <Dot />
              <span>Live calls use</span>
              <AccountName name={account.name} />
              {account.state === "needs-reconnect" ? (
                <NeedsReconnectTag />
              ) : null}
              {account.state === "removed" ? (
                <NeedsReconnectTag label="Removed" />
              ) : null}
            </>
          ) : null}
          {ended ? (
            <>
              <Dot />
              <span>Ended{ago(row.endedAt)}</span>
            </>
          ) : row.lastUsedAt ? (
            <>
              <Dot />
              <span>Last used{ago(row.lastUsedAt)}</span>
            </>
          ) : null}
        </p>
        {row.scopes.length ? (
          <p className="font-mono text-xs text-muted-foreground">
            {row.scopes.join(" ")}
          </p>
        ) : null}
        {refused ? (
          <p className="text-xs text-muted-foreground">
            Last refused{ago(refused.at)} with <Mono>{refused.error}</Mono>
            {refused.fault ? (
              <>
                , caused by the fault <Mono>{refused.fault}</Mono>
              </>
            ) : null}
            .
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {canSignInAgain && signIn.start ? (
          <Button
            size="sm"
            disabled={signIn.busy}
            onClick={() => void signIn.start?.()}
          >
            Sign in again
          </Button>
        ) : null}
        {!ended && row.mine ? (
          <Button size="sm" variant="outline" onClick={() => onExpire(row)}>
            Expire access token
          </Button>
        ) : null}
        {!ended && (row.mine || canEndOthers) ? (
          <Button size="sm" variant="outline" onClick={() => onEnd(row)}>
            End sign-in
          </Button>
        ) : null}
      </div>
    </li>
  );
}

/** MCPJam runs' row while it has no sign-in: the way back in. */
function RunsPlaceholder({
  yours,
  signIn,
}: {
  yours: YourMockSignIn;
  signIn: MockSignInAction;
}) {
  return (
    <li className="space-y-2 py-3">
      <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
        MCPJam runs <Badge variant="outline">Used by rounds</Badge>
      </p>
      <p className="text-xs text-muted-foreground">
        {yours.state === "none"
          ? "Not signed in. Sign in to grant every scope the mock declares."
          : endedSentence(yours.endedReason, "")}
      </p>
      {signIn.start ? (
        <Button
          size="sm"
          disabled={signIn.busy}
          onClick={() => void signIn.start?.()}
        >
          {yours.state === "none" ? "Sign in to the mock" : "Sign in again"}
        </Button>
      ) : null}
      {signIn.failure ? (
        <p role="alert" className="text-xs text-destructive">
          {signIn.failure}
        </p>
      ) : null}
    </li>
  );
}

function endTitle(row: MockSignInRow) {
  if (row.runSignIn && row.mine) return "End your sign-in for runs?";
  const name = clientName(row);
  return row.mine
    ? `End your ${name} sign-in?`
    : `End ${row.person.name}'s ${name} sign-in?`;
}

function endBody(row: MockSignInRow) {
  return row.runSignIn
    ? "Rounds can't run until you sign in to the mock again."
    : `${clientName(row)} must sign in to the mock again before its next call.`;
}

/**
 * Every sign-in to the mock this person may see, MCPJam's runs first, with
 * Expire access token on their own and End sign-in on their own, or on
 * anyone's for an editor of the mock. End asks to confirm.
 */
export function MockSignInList({
  list,
  yours,
  signIn,
  refreshTokens,
}: {
  list: MockSignIns | null | undefined;
  yours: YourMockSignIn;
  signIn: MockSignInAction;
  /** Whether the mock issues refresh tokens, so an expired token recovers. */
  refreshTokens: boolean;
}) {
  const expire = useMutation(expireMockSignIn);
  const end = useMutation(endMockSignIn);
  const [pending, setPending] = useState<MockSignInRow | null>(null);
  if (list === undefined) {
    return (
      <Skeleton
        role="status"
        aria-label="Loading sign-ins"
        className="h-16 w-full"
      />
    );
  }
  if (list === null) {
    return (
      <p className="text-sm text-destructive">
        Couldn't load the mock's sign-ins. Reload the page to try again.
      </p>
    );
  }
  const onExpire = async (row: MockSignInRow) => {
    const name = clientName(row);
    try {
      await expire({ signInId: row.id });
      toast.success(
        `The access token for ${name} expired. ${
          refreshTokens ? "Its next call refreshes it." : endBody(row)
        }`,
      );
    } catch {
      toast.error(`Couldn't expire the access token for ${name}. Try again.`);
    }
  };
  const onEnd = async (row: MockSignInRow) => {
    try {
      await end({ signInId: row.id });
      toast.success(`Sign-in ended. ${endBody(row)}`);
    } catch {
      toast.error(`Couldn't end the ${clientName(row)} sign-in. Try again.`);
    }
  };
  const hasRunsRow = list.signIns.some((row) => row.mine && row.runSignIn);
  return (
    <>
      <ul className="divide-y divide-border">
        {yours.state === "live" || hasRunsRow ? null : (
          <RunsPlaceholder yours={yours} signIn={signIn} />
        )}
        {list.signIns.map((row) => (
          <SignInRow
            key={row.id}
            row={row}
            canEndOthers={list.canEndOthers}
            refreshTokens={refreshTokens}
            signIn={signIn}
            onExpire={(target) => void onExpire(target)}
            onEnd={setPending}
          />
        ))}
      </ul>
      {list.canEndOthers ? (
        <p className="text-xs text-muted-foreground">
          You edit this mock, so you can end anyone's sign-in.
        </p>
      ) : null}
      <AlertDialog
        open={pending !== null}
        onOpenChange={(open) => !open && setPending(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {pending ? endTitle(pending) : null}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {pending ? endBody(pending) : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pending) void onEnd(pending);
                setPending(null);
              }}
            >
              End sign-in
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
