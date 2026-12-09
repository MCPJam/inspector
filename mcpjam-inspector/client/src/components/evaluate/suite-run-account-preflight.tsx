import { useMemo, useState } from "react";
import { useEvalAccountSelectionEnabled } from "@/hooks/useEvalAccountSelectionEnabled";
import { Button } from "@mcpjam/design-system/button";
import {
  buildProjectServerPath,
  navigateApp,
  routePaths,
} from "@/lib/app-navigation";
import { useServerActionsOptional } from "@/state/server-actions-context";
import type { MockRunSignInRefusal } from "@/shared/mock-sign-in-refusal";
import { PreflightNotice } from "./preflight-notice";
import type { RemoteServer } from "@/hooks/useProjects";
import {
  serverNameFrom,
  useSuiteAccountsView,
} from "@/hooks/use-suite-accounts";
import {
  chosenAccountProblems,
  hasAccountChoice,
  runsAsEntries,
  serverIdsForRefs,
  type AccountProblem,
  type RunsAsEntry,
  type SuiteAccountsServer,
} from "@/lib/evals/eval-accounts";
import {
  buildSuiteHostRunPlans,
  getEffectiveSuiteServers,
} from "../evals/helpers";
import type { EvalSuite } from "../evals/types";
import {
  getMcpServerDisplayName,
  isUnresolvableMcpServerRef,
} from "@/lib/mcp-server-display-name";

/** The account half of the Set up run preflight. Each field is absent until there is something to say. */
export type AccountPreflight = {
  sharedServers?: SuiteAccountsServer[];
  sharedServerName?: (serverId: string) => string;
  /** Chosen accounts the launch would refuse: removed, or needing reconnect. */
  accountProblems?: AccountProblem[];
  /** The accounts the run will use for the person, on servers they choose for. */
  runsAs?: RunsAsEntry[];
  /** Every server the run connects, by name, for the sheet's subheading. */
  serverNames?: string[];
  /** Both, for only the servers these refs (ids or names) name. */
  accountsFor?: (
    refs: readonly string[],
  ) => Pick<AccountPreflight, "accountProblems" | "runsAs" | "serverNames" | "sharedServers" | "sharedServerName">;
  /** The real server a mock of the project was made from. */
  realServerOf?: (mockId: string) => string | undefined;
};

/**
 * {@link AccountPreflight} for a suite, read for the same servers its
 * Accounts settings row lists, so the sheet and the row never disagree about
 * which accounts exist. A planned launch counts only the servers it connects.
 *
 * `useSuiteRunPreflight` calls this before its environment resolutions. That
 * read is the last one a render makes, and tests read the environments it
 * asked for from the last call.
 */
export function useSuiteAccountPreflight({
  suite,
  projectServers,
  planned,
}: {
  suite: EvalSuite;
  /** The project's servers, as the preflight already read them. */
  projectServers: RemoteServer[] | undefined;
  planned?: {
    environmentIds: readonly string[];
    serverRefs?: readonly string[];
  };
}): AccountPreflight {
  const plannedRefs = planned &&
    (planned.serverRefs ?? environmentServerRefs(suite, planned.environmentIds));
  const serverIds = useMemo(
    () => serverIdsForRefs(plannedRefs ?? getEffectiveSuiteServers(suite), projectServers),
    [suite, plannedRefs, projectServers],
  );
  const { view } = useSuiteAccountsView({ suiteId: suite._id, serverIds });
  const canChooseAccounts = useEvalAccountSelectionEnabled();
  const runRefs = plannedRefs ?? getEffectiveSuiteServers(suite);
  const namesFor = (refs: readonly string[]) =>
    runServerNames(refs, projectServers);
  const realServerOf = (mockId: string) =>
    projectServers?.find((server) => server._id === mockId)?.mock
      ?.baseServerId ?? undefined;
  if (!view) {
    const serverNames = namesFor(runRefs);
    return serverNames.length
      ? {
          serverNames,
          accountsFor: (refs) => ({ serverNames: namesFor(refs) }),
          realServerOf,
        }
      : { realServerOf };
  }
  const serverName = serverNameFrom(projectServers);
  const accountsFor = (refs: readonly string[]) => {
    const ids = new Set(serverIdsForRefs(refs, projectServers));
    const kept = {
      ...view,
      servers: view.servers.filter((s) => ids.has(s.serverId) && !s.managed),
    };
    const accountProblems = chosenAccountProblems(kept, serverName);
    return {
      ...(accountProblems.length ? { accountProblems } : {}),
      runsAs: runsAsEntries({ ...view, servers: view.servers.filter((s) => ids.has(s.serverId)) }, serverName),
      serverNames: namesFor(refs),
      sharedServers: canChooseAccounts
        ? view.servers.filter((s) => ids.has(s.serverId) && s.managed && hasAccountChoice(s))
        : [],
      sharedServerName: serverName,
    };
  };
  return { ...accountsFor(runRefs), accountsFor, realServerOf };
}

/**
 * The names of the servers these refs (ids or names) connect. A name no saved
 * server matches, like one an SDK run reported, is shown as given.
 */
export function runServerNames(
  refs: readonly string[],
  projectServers: RemoteServer[] | undefined,
): string[] {
  const options = { remoteServers: projectServers };
  return [
    ...new Set(
      refs
        .filter((ref) => !isUnresolvableMcpServerRef(ref, options))
        .map((ref) => getMcpServerDisplayName(ref, options)),
    ),
  ];
}

/**
 * The servers these environments connect, from the suite's list of its own.
 * Unknown when none is given or one isn't listed, so nothing is left out.
 */
function environmentServerRefs(
  suite: EvalSuite,
  environmentIds: readonly string[],
): string[] | undefined {
  const targets = environmentIds.map((id) =>
    suite.environmentTargets?.find((target) => target.environmentId === id),
  );
  if (!targets.length || !targets.every(Boolean)) return undefined;
  return targets.flatMap((target) => target?.serverNames ?? []);
}

/**
 * The account checks for only the clients or environments picked in the
 * sheet: a problem on a server that only an unpicked one uses doesn't stop
 * the run, and its accounts aren't ones the run uses.
 */
export function scopeAccountPreflight<T extends AccountPreflight>(
  preflight: T,
  suite: EvalSuite,
  selectedIds: readonly string[],
): T {
  const refs = suite.environmentIds?.length
    ? environmentServerRefs(suite, selectedIds)
    : suite.hostAttachments?.length
      ? // The launch's own per-client plans: a client with servers of its
        // own runs on those alone, not the suite's legacy list.
        buildSuiteHostRunPlans(suite)
          .filter(
            (plan) =>
              plan.namedHostId !== undefined &&
              selectedIds.includes(plan.namedHostId),
          )
          .flatMap((plan) => plan.serverIds)
      : undefined;
  if (!refs || !preflight.accountsFor) return preflight;
  return { ...preflight, accountProblems: undefined, ...preflight.accountsFor(refs) };
}

/**
 * One notice per chosen account the launch would refuse. Start stays off while
 * any is listed (`hasBlockingPreflight`): a run never swaps in an account
 * nobody chose.
 */
export function AccountPreflightNotices({
  preflight,
  disabled = false,
  onEditSettings,
}: {
  preflight: AccountPreflight;
  disabled?: boolean;
  /** Where a removed account is chosen again. */
  onEditSettings?: () => void;
}) {
  const problems = preflight.accountProblems ?? [];
  if (!problems.length) return null;
  return (
    <div className="space-y-2" data-testid="preflight-account-problems">
      {problems.map((problem) =>
        problem.kind === "needs_reconnect" ? (
          <PreflightNotice
            key={`reconnect:${problem.connectionId}`}
            tone="error"
            action={
              <Button
                variant="secondary"
                size="sm"
                disabled={disabled}
                aria-label={`Reconnect ${problem.serverName} ${problem.accountName}`}
                // The server's own page, where its Authorization tab lists the
                // account and reconnects it.
                onClick={() =>
                  navigateApp(buildProjectServerPath(problem.serverId))
                }
              >
                Reconnect
              </Button>
            }
          >
            <p>
              {problem.serverName} {problem.accountName} needs reconnect.
            </p>
          </PreflightNotice>
        ) : (
          <PreflightNotice key={`removed:${problem.serverId}`} tone="error">
            <p>
              An account chosen for {problem.serverName} was removed. Choose
              again in the suite's settings.{" "}
              {onEditSettings ? (
                <Button
                  variant="link"
                  size="sm"
                  className="h-auto p-0 text-sm text-foreground underline"
                  disabled={disabled}
                  onClick={onEditSettings}
                >
                  Open suite settings
                </Button>
              ) : null}
            </p>
          </PreflightNotice>
        ),
      )}
    </div>
  );
}

/**
 * A launch refused because the person's sign-in to a mock is missing, lacks a
 * scope, or uses a real-server account that can't be used. The backend's
 * sentence says which; the action fixes it: Sign in, Sign in again, or the
 * real server's page to reconnect or connect its account. Start again after.
 */
export function MockSignInPreflightNotice({
  refusal,
  message,
  realServerId,
  disabled = false,
}: {
  refusal: MockRunSignInRefusal;
  message: string;
  /** The real server the mock was made from, where its account is fixed. */
  realServerId?: string;
  disabled?: boolean;
}) {
  const signInToMock = useServerActionsOptional()?.signInToMock;
  const [signingIn, setSigningIn] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const server = refusal.serverName ?? "the real server";
  const fixesAccount =
    refusal.code === "MOCK_REAL_ACCOUNT_UNAVAILABLE" &&
    refusal.account !== "removed";
  const signIn = async () => {
    if (!signInToMock) return;
    setSigningIn(true);
    setFailure(null);
    try {
      const result = await signInToMock(refusal.mockId);
      if (result.kind === "error" || result.kind === "reauth_required")
        setFailure(result.error);
    } catch (error) {
      console.warn("[Set up run] Mock sign-in failed.", error);
      setFailure(
        `Couldn't start the sign-in to ${refusal.mockName}. Try again.`,
      );
    } finally {
      setSigningIn(false);
    }
  };
  const action = fixesAccount ? (
    <Button
      variant="secondary"
      size="sm"
      disabled={disabled}
      aria-label={
        refusal.account === "none" ? undefined : `Reconnect ${server}`
      }
      // The real server's page, where its Authorization tab connects or
      // reconnects the account.
      onClick={() =>
        navigateApp(
          realServerId
            ? buildProjectServerPath(realServerId)
            : routePaths.servers,
        )
      }
    >
      {refusal.account === "none" ? `Connect ${server}` : "Reconnect"}
    </Button>
  ) : signInToMock ? (
    <Button
      variant="secondary"
      size="sm"
      disabled={disabled || signingIn}
      aria-label={`Sign in to ${refusal.mockName}${refusal.code === "MOCK_SIGN_IN_REQUIRED" ? "" : " again"}`}
      onClick={() => void signIn()}
    >
      {refusal.code === "MOCK_SIGN_IN_REQUIRED" ? "Sign in" : "Sign in again"}
    </Button>
  ) : undefined;
  return (
    <PreflightNotice action={action}>
      <p className="text-destructive" data-testid="preflight-mock-sign-in">
        {message}
      </p>
      {failure ? (
        <p role="alert" className="text-destructive">
          {failure}
        </p>
      ) : null}
    </PreflightNotice>
  );
}
