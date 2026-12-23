import { Badge } from "@mcpjam/design-system/badge";
import { useSuiteAccounts } from "@/hooks/use-suite-accounts";
import { useEvalAccountSelectionEnabled } from "@/hooks/useEvalAccountSelectionEnabled";
import {
  sharedAccounts,
  type SharedEvalAccountSelection,
  type SuiteAccountsServer,
} from "@/lib/evals/eval-accounts";
import { AccountPicker, ServerLabel } from "./account-picker";
import type { EvalCase, EvalSuite } from "./types";

function savedAccount(server: SuiteAccountsServer, connectionId: string) {
  return sharedAccounts(server).find((account) => account.connectionId === connectionId);
}

function withSelection(
  selections: readonly SharedEvalAccountSelection[] | undefined,
  serverId: string,
  connectionId: string,
): SharedEvalAccountSelection[] {
  const remaining = (selections ?? []).filter(
    (entry) => entry.serverId !== serverId,
  );
  return connectionId ? [...remaining, { serverId, connectionId }] : remaining;
}

/**
 * A saved setting follows whoever runs the suite. The run picker can name
 * the actual member's default.
 */
function inheritFor(server: SuiteAccountsServer, suiteAccount?: string, editing = false) {
  if (suiteAccount) {
    const account = savedAccount(server, suiteAccount);
    if (!account) return { label: "Suite account unavailable" };
    return {
      label: `Suite default · ${account.name}`,
      accountName: account.name,
      access: account.access,
      note: "(suite default)",
    };
  }
  if (editing) return { label: "Each member's default" };
  const fallback = server.accounts.find((account) => account.isDefault);
  return fallback
    ? {
        label: fallback.automaticDefault
          ? `Selected automatically · ${fallback.name}`
          : `Your default · ${fallback.name}`,
        accountName: fallback.name,
        access: fallback.access,
        note: fallback.automaticDefault ? "(automatic)" : "(your default)",
      }
    : undefined;
}

type RunAccounts = {
  selections?: SharedEvalAccountSelection[];
  suiteDefaults?: SharedEvalAccountSelection[];
  cases?: readonly EvalCase[];
};

function selectedId(server: SuiteAccountsServer, choices?: SharedEvalAccountSelection[]) {
  return choices?.find((entry) => entry.serverId === server.serverId)?.connectionId;
}

/** Follow case, run, suite, default order. A removed pin can still be personal for its owner. */
export function runAccountIssue(
  server: SuiteAccountsServer,
  { selections, suiteDefaults, cases }: RunAccounts,
) {
  const pins = (cases ?? []).map((item) => selectedId(server, item.accounts));
  if (pins.some((id) => id && savedAccount(server, id)?.needsReauth !== false)) {
    return "A case uses an unavailable account. Choose another account in that case.";
  }
  if (pins.length && pins.every(Boolean)) return;
  const selected = selectedId(server, selections);
  const suite = selectedId(server, suiteDefaults) ?? server.suiteConnectionId;
  const account = selected
    ? server.accounts.find((row) => row.connectionId === selected)
    : suite
      ? savedAccount(server, suite)
      : server.accounts.find((row) => row.isDefault);
  if (account && !account.needsReauth) return;
  return server.accounts.some((row) => !row.needsReauth)
    ? "Choose an account for this run."
    : "Open the server and connect an account before running.";
}

/** "1 case uses its own account (Personal)". */
export function casePinsNote(
  server: SuiteAccountsServer,
  cases: readonly EvalCase[] | undefined,
): string | null {
  const names = (cases ?? []).flatMap((test) => {
    const pin = selectedId(server, test.accounts);
    return pin ? [savedAccount(server, pin)?.name ?? "Account unavailable"] : [];
  });
  if (!names.length) return null;
  const unique = [...new Set(names)].join(", ");
  return names.length === 1
    ? `1 case uses its own account (${unique})`
    : `${names.length} cases use their own accounts (${unique})`;
}

/**
 * One account picker per shared server, as a settings field. The server is
 * named only when there are several, since a single one is in the heading.
 */
export function SharedServerAccountRows({
  servers,
  serverName,
  selections,
  onChange,
  disabled,
  suiteDefaults,
  editingSuite,
  cases,
}: RunAccounts & {
  servers: SuiteAccountsServer[];
  serverName: (serverId: string) => string;
  onChange: (value: SharedEvalAccountSelection[]) => void;
  disabled: boolean;
  /** Choosing the suite default itself, so there is none to inherit. */
  editingSuite?: boolean;
}) {
  const several = servers.length > 1;
  return (
    <div className="space-y-3">
      {servers.map((server) => {
        const { serverId } = server;
        const name = serverName(serverId);
        const selected = selectedId(server, selections) ?? "";
        const suiteAccount = editingSuite
          ? undefined
          : (selectedId(server, suiteDefaults) ?? server.suiteConnectionId);
        const note = casePinsNote(server, cases);
        return (
          <div key={serverId} className="space-y-1.5">
            {several ? <ServerLabel name={name} className="text-xs" /> : null}
            <AccountPicker
              variant="field"
              ariaLabel={`${name} account`}
              accounts={editingSuite ? sharedAccounts(server) : server.accounts}
              value={selected}
              disabled={disabled}
              inherit={inheritFor(server, suiteAccount, editingSuite)}
              error={editingSuite ? undefined : runAccountIssue(server, { selections, suiteDefaults, cases })}
              onChange={(connectionId) =>
                onChange(withSelection(selections, serverId, connectionId))
              }
            />
            {note ? (
              <p className="text-xs text-muted-foreground">{note}</p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

/**
 * "Runs as [W] Work (suite default) ▾ · [server] Mail" under a case's title:
 * the account saved on the case, one picker per shared server.
 */
export function CaseAccountPicker({
  suite,
  projectId,
  selections,
  onChange,
  disabled,
  className,
}: {
  suite: EvalSuite;
  projectId?: string | null;
  selections?: SharedEvalAccountSelection[];
  onChange: (value: SharedEvalAccountSelection[]) => void;
  disabled: boolean;
  className?: string;
}) {
  const { view, serverName } = useSuiteAccounts(
    suite,
    projectId ?? suite.projectId,
  );
  const enabled = useEvalAccountSelectionEnabled();
  if (!enabled && !selections?.length) return null;
  // A single share can differ from the member's default.
  const servers = view?.servers.filter(
    (server) =>
      server.mode === "shared" &&
      server.managed &&
      (sharedAccounts(server).length || server.suiteConnectionId ||
        selections?.some((entry) => entry.serverId === server.serverId)),
  );
  if (!servers?.length) return null;
  return (
    <div
      className={className}
      data-testid="case-accounts-shared"
    >
      {servers.map((server) => {
        const { serverId } = server;
        const name = serverName(serverId);
        const pinned = selectedId(server, selections) ?? "";
        return (
          <div
            key={serverId}
            className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground"
          >
            <span>Runs as</span>
            <AccountPicker
              ariaLabel={`${name} account`}
              accounts={sharedAccounts(server)}
              value={pinned}
              disabled={disabled || !enabled}
              inherit={inheritFor(server, server.suiteConnectionId, true)}
              onChange={(connectionId) =>
                onChange(withSelection(selections, serverId, connectionId))
              }
            />
            {pinned ? (
              <Badge
                variant="outline"
                className="px-1.5 py-0 text-[10px] font-normal text-muted-foreground"
              >
                Pinned
              </Badge>
            ) : null}
            <span aria-hidden>·</span>
            <ServerLabel name={name} />
          </div>
        );
      })}
    </div>
  );
}
