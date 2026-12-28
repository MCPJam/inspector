/**
 * MCPJam's consent page for mock sign-in, where a mock's authorize endpoint
 * sends the browser. AuthKit and no Convex, like the connection handoff page.
 */
import { useState } from "react";
import { HandoffPrimaryButton } from "@/components/server-connections/HandoffPrimaryButton";
import { ErrorCard } from "@/components/ui/error-card";
import { bestEffortAccessToken } from "@/components/server-connections/handoff-api";
import { useInspectorAuth } from "@/hooks/use-inspector-auth";
import { useOnceAuthSettled } from "@/hooks/use-once-auth-settled";
import { pauseQueriesBeforeAuthClear } from "@/lib/auth/pause-queries-before-auth-clear";
import { startSessionRevocation } from "@/lib/auth/revoke-session";
import { markSignOutInProgress } from "@/lib/auth/sign-out-latch";
import {
  HANDOFF_SIGN_IN_STATE_KEY,
  rememberHandoffSignInReturn,
} from "@/lib/server-connection-handoff";
import {
  ConsentRefusedError,
  decideConsent,
  readConsentRequest,
  type ConsentDecision,
  type ConsentRefusal,
  type ConsentRequest,
  type ConsentTarget,
} from "./consent-api";
import { ConsentForm } from "./ConsentForm";
import { refusalText } from "./refusal-text";
import { ConsentScreen, failureCard, Working } from "./ConsentScreen";

type View =
  | { kind: "loading" }
  | { kind: "ready"; request: ConsentRequest }
  | { kind: "refused"; refusal: ConsentRefusal }
  | { kind: "failed"; error: unknown };

const refused = (reason: ConsentRefusal["reason"]): View => ({
  kind: "refused",
  refusal: { reason },
});

/** The one way out of these refusals, and its label while it runs. */
const ACTIONS = {
  sign_in_required: ["Sign in to MCPJam", "Opening sign-in…"],
  no_project_access: ["Switch account", "Signing out…"],
};

function readParams(): ConsentTarget | null {
  const params = new URLSearchParams(window.location.search);
  const mockId = params.get("mock");
  const requestId = params.get("request");
  return mockId && requestId ? { mockId, requestId } : null;
}

export function MockConsentPage() {
  const { getAccessToken, isLoading, signIn, signOut, user } =
    useInspectorAuth();
  const [params] = useState(readParams);
  const [view, setView] = useState<View>(
    params ? { kind: "loading" } : refused("request_not_found"),
  );
  const [busy, setBusy] = useState(false);
  const here = `${window.location.pathname}${window.location.search}`;

  /** The bearer for a call; a refusal names what the person can do about it. */
  const call = async <T,>(
    send: (target: ConsentTarget, token: string) => Promise<T>,
  ) => {
    const token = await bestEffortAccessToken(getAccessToken);
    try {
      if (!token) throw new ConsentRefusedError({ reason: "sign_in_required" });
      return params && (await send(params, token));
    } catch (error) {
      if (!(error instanceof ConsentRefusedError)) throw error;
      setView({ kind: "refused", refusal: error.refusal });
      return null;
    }
  };

  const load = async () => {
    setView({ kind: "loading" });
    try {
      const request = await call(readConsentRequest);
      if (request) setView({ kind: "ready", request });
    } catch (error) {
      setView({ kind: "failed", error });
    }
  };

  // Signing in or out leaves this page, so once is enough.
  useOnceAuthSettled(isLoading, () => {
    if (params) void (user ? load() : setView(refused("sign_in_required")));
  });

  const decide = async (decision: ConsentDecision) => {
    const redirectTo = await call((target, token) =>
      decideConsent(target, decision, token),
    );
    if (redirectTo) window.location.assign(redirectTo);
  };

  /** The main tree's sign-in callback brings the person back `here`. */
  const signInAndReturn = () => {
    setBusy(true);
    const nonce = rememberHandoffSignInReturn(here, window.location.origin);
    void Promise.resolve(
      signIn(nonce ? { state: { [HANDOFF_SIGN_IN_STATE_KEY]: nonce } } : {}),
    ).then(
      (result) => setBusy(result !== "blocked"),
      () => setBusy(false),
    );
  };

  /** Sign out as the handoff page does, then open this request again. */
  const switchAccount = () => {
    setBusy(true);
    markSignOutInProgress();
    pauseQueriesBeforeAuthClear();
    const back = () => window.location.assign(here);
    // A failed sign-out still reloads: the page re-reads the session.
    void startSessionRevocation(getAccessToken)
      .then(() => signOut({ navigate: false }))
      .then(back, back);
  };

  if (view.kind === "ready") {
    return (
      <ConsentForm
        request={view.request}
        signedInAs={user?.email ?? null}
        onDecide={decide}
      />
    );
  }
  const reason = view.kind === "refused" && view.refusal.reason;
  const [title, ...text] =
    view.kind === "refused"
      ? refusalText(view.refusal, user?.email ?? null)
      : ["Mock sign-in"];
  return (
    <ConsentScreen title={title} text={text}>
      {view.kind === "loading" ? (
        <Working>Opening this sign-in request…</Working>
      ) : view.kind === "failed" ? (
        <ErrorCard
          error={failureCard(
            view.error,
            "Couldn't load this sign-in request. Start sign-in again from the app.",
          )}
          onRetry={() => void load()}
        />
      ) : reason === "sign_in_required" || reason === "no_project_access" ? (
        <HandoffPrimaryButton
          type="button"
          disabled={busy}
          onClick={
            reason === "sign_in_required" ? signInAndReturn : switchAccount
          }
        >
          {ACTIONS[reason][busy ? 1 : 0]}
        </HandoffPrimaryButton>
      ) : null}
    </ConsentScreen>
  );
}
