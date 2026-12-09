import type { ReactNode } from "react";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { RunsAsLine } from "@/components/evaluate/suite-runs-as";
import { runsAsEntries, type SignInRead } from "./climb-sign-in-api";

/** A text button in the header's link style, like "Baseline run". */
export function LineLink({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="cursor-pointer underline underline-offset-2 hover:text-foreground"
    >
      {children}
    </button>
  );
}

/**
 * The line under the climb's title: who rounds run as on the mock and, when
 * it makes live calls, on the real server. Shown only while rounds have a
 * sign-in; otherwise a notice says why they can't run.
 */
export function ClimbSignInLine({
  read,
  realServerId,
  onOpenDetails,
}: {
  read: SignInRead;
  realServerId: string;
  onOpenDetails?: () => void;
}) {
  if (read.status === "loading") {
    return (
      <div
        role="status"
        aria-label="Loading the mock's sign-in"
        className="py-0.5"
      >
        <Skeleton className="h-4 w-72" />
      </div>
    );
  }
  if (read.status !== "ready" || read.mock.signIn.yours.state !== "live") {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <RunsAsLine entries={runsAsEntries(read.mock, realServerId)} />
      {onOpenDetails ? (
        <>
          <span aria-hidden>·</span>
          <LineLink onClick={onOpenDetails}>Sign-in details</LineLink>
        </>
      ) : null}
    </div>
  );
}
