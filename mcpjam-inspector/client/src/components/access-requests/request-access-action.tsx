import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { Button } from "@mcpjam/design-system/button";
import { GuestSignInButton } from "@/components/auth/GuestSignInMessage";
import { useDbUserReady } from "@/contexts/db-user-ready-context";
import { useInspectorAuth } from "@/hooks/use-inspector-auth";
import { getAnalyticsAnonymousId } from "@/lib/analytics";
import { convexErrMessage } from "@/lib/convex-error";
import { trackProjectAccessRequestResumed } from "@/lib/project-route-telemetry";
import { toast } from "@/lib/toast";
import { requestProjectAccessRef } from "./access-request-api";
import {
  REQUEST_WINDOW_MS,
  consumePendingAccessRequest,
  readPendingAccessRequest,
  readSentRequests,
  rememberSentRequest,
  savePendingAccessRequest,
  sha256HexClient,
} from "./pending-access-request";

/** How long a resumed signed-out request waits for the Convex user row. */
const DB_USER_READY_TIMEOUT_MS = 15_000;

/**
 * The primary action on the unavailable-project screen. It renders the same
 * for every project id: the request mutation answers `sent` whether or not
 * the project exists, so nothing here branches on the project.
 */
export function RequestAccessAction({ projectId }: { projectId: string }) {
  const { user, isLoading } = useInspectorAuth();
  const ready = useDbUserReady();

  if (isLoading) return null;
  if (!user) {
    const anonId = getAnalyticsAnonymousId();
    return (
      <GuestSignInButton
        size="sm"
        label="Sign in to ask for access"
        location="project_route_inaccessible"
        extraEventProps={{
          pending_project_id_hash: sha256HexClient(projectId),
          ...(anonId ? { pre_signin_anon_id: anonId } : {}),
        }}
        onBeforeSignIn={() =>
          savePendingAccessRequest(projectId, getAnalyticsAnonymousId())
        }
      />
    );
  }
  return (
    <SignedInRequestButton
      key={`${user.id}:${projectId}`}
      storageKey={`${user.id}:${projectId}`}
      projectId={projectId}
      ready={ready}
    />
  );
}

function SignedInRequestButton({
  projectId,
  storageKey,
  ready,
}: {
  projectId: string;
  storageKey: string;
  ready: boolean;
}) {
  const requestAccess = useMutation(requestProjectAccessRef);
  const [sentAt, setSentAt] = useState<number | null>(
    () => readSentRequests()[storageKey] ?? null,
  );
  const [sending, setSending] = useState(false);
  const resumedRef = useRef(false);
  const notReadyReportedRef = useRef(false);
  const sent = sentAt !== null;
  const hasPendingResume = readPendingAccessRequest(projectId) !== null;

  const send = useCallback(
    async (options?: {
      fromSigninResume?: boolean;
      preSigninAnonId?: string | null;
    }) => {
      const fromSigninResume = Boolean(options?.fromSigninResume);
      setSending(true);
      try {
        await requestAccess(
          fromSigninResume
            ? { projectId, fromSigninResume: true }
            : { projectId },
        );
        setSentAt(rememberSentRequest(storageKey));
        if (fromSigninResume) {
          trackProjectAccessRequestResumed({
            outcome: "sent",
            projectIdHash: sha256HexClient(projectId),
            preSigninAnonId: options?.preSigninAnonId ?? null,
          });
        }
      } catch (error) {
        if (fromSigninResume) {
          trackProjectAccessRequestResumed({
            outcome: "failed",
            projectIdHash: sha256HexClient(projectId),
            preSigninAnonId: options?.preSigninAnonId ?? null,
          });
        }
        toast.error(
          convexErrMessage(error, "Could not send the request. Try again."),
        );
      } finally {
        setSending(false);
      }
    },
    [projectId, requestAccess, storageKey],
  );

  // One lifecycle effect for this button:
  // 1) Resume a signed-out "Sign in to ask for access" once `ready` is true,
  //    or report `not_ready` if the Convex user row never arrives in time.
  // 2) Clear `sentAt` when the 24h dedupe window expires while open.
  useEffect(() => {
    if (!resumedRef.current && ready) {
      const pending = consumePendingAccessRequest(projectId);
      if (pending) {
        resumedRef.current = true;
        if (sentAt !== null) {
          trackProjectAccessRequestResumed({
            outcome: "sent",
            projectIdHash: sha256HexClient(projectId),
            preSigninAnonId: pending.anonId,
          });
          return;
        }
        void send({
          fromSigninResume: true,
          preSigninAnonId: pending.anonId,
        });
        return;
      }
    }

    const delayMs =
      !ready && hasPendingResume && !notReadyReportedRef.current
        ? DB_USER_READY_TIMEOUT_MS
        : sentAt !== null
          ? sentAt + REQUEST_WINDOW_MS - Date.now()
          : null;
    if (delayMs === null) return;

    const timer = window.setTimeout(() => {
      if (!ready) {
        if (notReadyReportedRef.current) return;
        const pending = readPendingAccessRequest(projectId);
        if (pending) {
          notReadyReportedRef.current = true;
          trackProjectAccessRequestResumed({
            outcome: "not_ready",
            projectIdHash: sha256HexClient(projectId),
            preSigninAnonId: pending.anonId,
          });
        }
      } else {
        setSentAt(null);
      }
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [ready, hasPendingResume, projectId, send, sentAt]);

  // Until the Convex user row exists the request would fail with "User not
  // found", which a colleague who just signed up from this link would hit.
  if (!ready) {
    return (
      <Button type="button" size="sm" disabled>
        {hasPendingResume ? "Sending request…" : "Ask for access"}
      </Button>
    );
  }

  return (
    <Button
      type="button"
      size="sm"
      disabled={sent || sending}
      onClick={() => void send()}
    >
      {sent ? "Request sent" : sending ? "Sending request…" : "Ask for access"}
    </Button>
  );
}
