import { useId, useRef, useState, type ReactNode } from "react";
import { MoreHorizontal, Plus, Users } from "lucide-react";
import { toast } from "sonner";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mcpjam/design-system/popover";
import { useProjectMembers, type ProjectMember } from "@/hooks/useProjects";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@mcpjam/design-system/dropdown-menu";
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
import { useHostedOAuthConnections } from "@/hooks/use-hosted-oauth-connections";
import { updateOAuthConnection } from "@/lib/apis/web/oauth-connections";
import {
  useSignInSharing,
  type SharingOperation,
  type UpdateSharing,
} from "@/hooks/use-sign-in-sharing";
import {
  connectionAccessLabel,
  connectionLabel,
  connectionLabels,
  MAX_ACCOUNT_ROWS_PER_SERVER,
  MAX_LIVE_ACCOUNTS_PER_SERVER,
  type ConnectionIntent,
  type OAuthConnection,
} from "@/shared/oauth-connections";
import {
  SignInSharingControl,
  sharingOperations,
  sharingActionLabel,
} from "./SignInSharingControl";
import {
  EXPIRY_UNKNOWN,
  formatAccountTime,
} from "@/lib/evals/run-account-credentials";

/**
 * Who the server says the account is, for the line under its name: under a
 * rename, the email or name the server shared, so a renamed account still
 * shows which login it is; under an email, the profile name, which tells two
 * accounts on one address apart. Nothing that would repeat the name.
 */
function serverIdentityOf(
  connection: OAuthConnection,
  name: string,
): string | undefined {
  const profile = connection.profile;
  const detail = connection.label
    ? profile?.email || profile?.name || profile?.nickname
    : name === profile?.email
      ? profile?.name || profile?.nickname
      : undefined;
  return detail && detail !== name ? detail : undefined;
}

/**
 * When a shared or uploaded account's token stops working. Nobody signs in
 * to renew one, so its expiry is worth showing, and an opaque token uploaded
 * without `expires_in` has none to show.
 */
function expiryOf(connection: OAuthConnection): string | undefined {
  if (!connection.hostedOnly) return undefined;
  const { expiresAt } = connection;
  if (expiresAt === undefined) return EXPIRY_UNKNOWN;
  return `${expiresAt <= Date.now() ? "Expired" : "Expires"} ${formatAccountTime(expiresAt)}`;
}

/** Who the account is on the server, whether it is the default, and its expiry. */
function captionOf(
  connection: OAuthConnection,
  name: string,
): string | undefined {
  if (connection.needsReauth) return undefined;
  return (
    [
      serverIdentityOf(connection, name),
      connection.isDefault ? "Default" : null,
      connection.access && connection.access !== "personal"
        ? connection.localDeliveryAllowed
          ? "Local runs allowed"
          : "Hosted only"
        : null,
      expiryOf(connection),
    ]
      .filter(Boolean)
      .join(" · ") || undefined
  );
}

/** The words that differ between an MCP server's accounts and other kinds. */
export interface AccountListTerms {
  /** The row's note when the account can't be used until someone acts. */
  needsReauth: string;
  /** The row menu's way to fix it. Without one, the menu offers none. */
  reauthenticate?: string;
  /** What removing an account deletes. */
  removeBody: string;
}

export const SERVER_ACCOUNT_TERMS: AccountListTerms = {
  needsReauth: "Needs reconnect",
  reauthenticate: "Reconnect",
  removeBody: "MCPJam will remove this connection and its stored credentials.",
};

/** When a list stops taking accounts, and what it says then. */
export interface AccountListLimit {
  /** Accounts that hold a token. */
  live: number;
  /** Every row, counting the ones that need reconnecting. */
  rows: number;
  /**
   * Why adding is off, by the limit the list hit. At the live limit, removing
   * an account that needs reconnecting frees no room, so its note says which
   * to remove. Without it, no note shows.
   */
  full?: { live: string; rows: string };
}

export const SERVER_ACCOUNT_LIMIT: AccountListLimit = {
  live: MAX_LIVE_ACCOUNTS_PER_SERVER,
  rows: MAX_ACCOUNT_ROWS_PER_SERVER,
  full: {
    live: `A server holds up to ${MAX_LIVE_ACCOUNTS_PER_SERVER} connected accounts, not counting ones that need reconnecting. Remove a connected account to connect another.`,
    rows: `A server holds up to ${MAX_ACCOUNT_ROWS_PER_SERVER} accounts, counting ones that need reconnecting. Remove one to connect another.`,
  },
};

export function ConnectionAccountsSection({
  projectId,
  serverId,
  enabled,
  onAuthenticate,
  onSwitch,
  signInPending,
}: {
  projectId?: string | null;
  serverId?: string | null;
  enabled: boolean;
  onAuthenticate: (intent: ConnectionIntent) => void | Promise<void>;
  onSwitch: () => void | Promise<void>;
  signInPending?: boolean;
}) {
  const sharing = useSignInSharing({ projectId, serverId, enabled });
  const { connections, shared, localDeliveryAllowed, loaded, error, refetch } =
    useHostedOAuthConnections(projectId, serverId, enabled);
  const { activeMembers } = useProjectMembers({
    projectId: projectId ?? null,
    isAuthenticated:
      enabled &&
      connections.some((row) => !!row.access && row.access !== "personal"),
  });
  if (!enabled || !projectId || !serverId) return null;
  return (
    <ConnectionAccountsList
      key={serverId}
      members={activeMembers.filter((member) => member.hasAccess)}
      connections={connections}
      shared={loaded ? shared : undefined}
      error={error}
      onReload={refetch}
      isAdmin={sharing.isAdmin}
      localDeliveryAllowed={localDeliveryAllowed}
      onSharingChange={loaded ? sharing.setSharing : undefined}
      onAuthenticate={onAuthenticate}
      signInPending={signInPending}
      onUpdate={async (connection, operation, label) => {
        await updateOAuthConnection(
          projectId,
          serverId,
          connection.connectionId,
          operation,
          label,
        );
        if (operation === "default" || operation === "delete") await onSwitch();
      }}
    />
  );
}

function AccountAudience({ members, identity, access }: {
  members: ProjectMember[];
  identity: string;
  access: string;
}) {
  const count = `${members.length} ${members.length === 1 ? "member" : "members"}`;
  return (
    <Popover>
      <PopoverTrigger
        type="button"
        className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`${identity}, ${access}, ${count}. View members`}
      >
        <Users aria-hidden className="size-3.5" />
        {count}
      </PopoverTrigger>
      <PopoverContent portalled={false} align="start" aria-label={`Who can use ${identity}`}>
        <p className="text-sm font-medium">{access}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Everyone in this project can use this account.
        </p>
        <ul className="mt-3 max-h-56 space-y-2 overflow-y-auto text-sm">
          {members.map((member) => (
            <li key={member._id} className="break-words">
              {member.user?.name || member.email}
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

/** Web clients and older backends still use the list-wide sharing state. */
export function ConnectionAccountsList({
  members = [],
  connections,
  shared,
  error,
  onReload,
  isAdmin,
  sharingControl,
  onSharingChange,
  localDeliveryAllowed,
  onAuthenticate,
  signInPending = false,
  onUpdate,
  terms = SERVER_ACCOUNT_TERMS,
  limit = SERVER_ACCOUNT_LIMIT,
}: {
  members?: ProjectMember[];
  connections: OAuthConnection[];
  /** Undefined until the server's list answers. */
  shared: boolean | undefined;
  /** On a shared server: whether members' local apps may use its accounts. */
  localDeliveryAllowed?: boolean;
  error?: string;
  /** Loads the list again after it failed to load. */
  onReload?: () => void;
  isAdmin: boolean;
  sharingControl?: ReactNode;
  onSharingChange?: UpdateSharing;
  /** Adds an account or signs one in again. Without it the list offers neither. */
  onAuthenticate?: (intent: ConnectionIntent) => void | Promise<void>;
  /** A sign-in to this server is under way, so another can't start. */
  signInPending?: boolean;
  onUpdate: (
    connection: OAuthConnection,
    operation: "label" | "default" | "delete",
    label?: string,
  ) => Promise<void>;
  terms?: AccountListTerms;
  limit?: AccountListLimit;
}) {
  const perAccount = connections.some((row) => row.access !== undefined);
  const projectOnly = shared && !perAccount;
  // Keep the original index for unnamed accounts and confirmation labels.
  const rows = Array.from(connections.entries()).sort(
    ([, a], [, b]) => Number(b.isDefault) - Number(a.isDefault),
  );
  const needsDefault =
    perAccount &&
    !connections.some((row) => row.isDefault) &&
    connections.some((row) => !row.needsReauth);
  const canAdd = !projectOnly || isAdmin;
  const owned = connections.filter(
    (row) => row.access !== "shared" && row.access !== "project",
  );
  const [pending, setPending] = useState<{
    connectionId: string;
    operation: SharingOperation;
    name: string;
  }>();
  // An account that needs reconnecting holds no token, so it counts only
  // toward the row limit.
  const atLiveLimit =
    owned.filter((connection) => !connection.needsReauth).length >= limit.live;
  const atAccountLimit = atLiveLimit || owned.length >= limit.rows;
  const fullNote =
    atAccountLimit && limit.full
      ? limit.full[atLiveLimit ? "live" : "rows"]
      : undefined;
  const limitNoteId = useId();
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState<string>();
  const renameRef = useRef<HTMLInputElement>(null);
  // A blur that arrives before the field ever held focus commits nothing.
  const renameHeldFocus = useRef(false);
  // Set when Rename is picked. The field takes focus only once the menu has
  // closed: while it is open, the menu's focus trap pulls focus back out of
  // the field, and on close it hands focus to its trigger — either blur would
  // close the edit the instant it opened.
  const renameOnMenuClose = useRef(false);
  const [removing, setRemoving] = useState<OAuthConnection>();

  const update = async (
    connection: OAuthConnection,
    operation: "label" | "default" | "delete",
    label?: string,
  ) => {
    setBusy(true);
    try {
      await onUpdate(connection, operation, label);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not update account");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 pt-2">
      {sharingControl ? <div className="pb-2">{sharingControl}</div> : null}
      <p className="text-xs font-medium text-muted-foreground">
        {projectOnly ? "Project accounts" : "Connected accounts"}
      </p>

      {error && (
        <div className="flex items-center gap-2">
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
          {onReload ? (
            <Button variant="ghost" size="sm" onClick={onReload}>
              Reload accounts
            </Button>
          ) : null}
        </div>
      )}

      {/* Whoever has no share control still sees that the server is shared. */}
      {projectOnly && !sharingControl ? (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <Users aria-hidden className="mt-px size-3.5 shrink-0" />
          {localDeliveryAllowed
            ? "Shared with the project. Your runs, including your local app's, can act as these accounts, and project admins manage them."
            : "Shared with the project. Your hosted runs can act as these accounts, and project admins manage them. To use them from your local app, ask a project admin to turn on Allow local runs."}
        </p>
      ) : null}
      {projectOnly && !connections.length ? (
        <p className="text-xs text-muted-foreground">
          {isAdmin
            ? "No project accounts yet. Connect one so members' runs can use it."
            : "No project accounts yet. Ask a project admin to connect one."}
        </p>
      ) : null}

      {needsDefault && (
        <p className="text-xs text-foreground">
          Open an account menu and choose Set as default.
        </p>
      )}

      <div className="space-y-1">
        {rows.map(([index, connection]) => {
          // The user's name for the account, else the server's, else its
          // stored number: one name per account, the same as chat's.
          const identity = connectionLabel(connection, index);
          const caption = captionOf(connection, identity);
          const access = connectionAccessLabel(connection.access);
          const canEdit = connection.access
            ? connection.access !== "shared" &&
              (connection.access !== "project" || isAdmin)
            : !shared || isAdmin;
          const canSetDefault =
            (!connection.isDefault || connection.automaticDefault) &&
            (canEdit || !!access);
          const operations =
            isAdmin && onSharingChange ? sharingOperations(connection) : [];
          return (
            <div
              key={connection.connectionId}
              className="flex items-center gap-3 rounded-lg px-1 py-1.5"
            >
              <span
                aria-hidden
                className="flex size-8 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-medium text-secondary-foreground uppercase"
              >
                {identity.slice(0, 1)}
              </span>

              <div className="min-w-0 flex-1">
                {renaming === connection.connectionId ? (
                  <Input
                    ref={renameRef}
                    onFocus={() => {
                      renameHeldFocus.current = true;
                    }}
                    aria-label={`Name for ${identity}${
                      caption ? `: ${caption}` : ""
                    }`}
                    defaultValue={connection.label ?? ""}
                    placeholder="Add a name"
                    maxLength={64}
                    disabled={busy}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur();
                      if (event.key === "Escape") setRenaming(undefined);
                    }}
                    onBlur={(event) => {
                      if (!renameHeldFocus.current) return;
                      setRenaming(undefined);
                      if (event.target.value !== (connection.label ?? ""))
                        void update(connection, "label", event.target.value);
                    }}
                  />
                ) : (
                  <>
                    <p className="truncate text-sm text-foreground">
                      {identity}
                    </p>
                    {(access || caption || connection.needsReauth) && (
                      <div className="flex items-center gap-1 text-xs text-muted-foreground">
                        {access &&
                          (connection.access !== "personal" &&
                          members.length > 0 ? (
                            <AccountAudience
                              members={members}
                              identity={identity}
                              access={access}
                            />
                          ) : (
                            <span className="shrink-0">{access}</span>
                          ))}
                        {access && (caption || connection.needsReauth) && (
                          <span aria-hidden>·</span>
                        )}
                        {connection.needsReauth ? (
                          <span className="truncate text-destructive">
                            {terms.needsReauth}
                          </span>
                        ) : (
                          caption && <span className="truncate">{caption}</span>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>

              {canEdit || canSetDefault ? (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      disabled={busy}
                      // Two accounts can share an address, so the caption has
                      // to disambiguate or both buttons read the same.
                      aria-label={`Manage ${identity}${access ? `, ${access}` : ""}${
                        caption ? `: ${caption}` : ""
                      }`}
                    >
                      <MoreHorizontal className="size-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    onCloseAutoFocus={(event) => {
                      if (!renameOnMenuClose.current) return;
                      renameOnMenuClose.current = false;
                      event.preventDefault();
                      renameRef.current?.focus();
                      renameRef.current?.select();
                    }}
                  >
                    {canEdit && (
                      <DropdownMenuItem
                        onSelect={() => {
                          renameHeldFocus.current = false;
                          renameOnMenuClose.current = true;
                          setRenaming(connection.connectionId);
                        }}
                      >
                        Rename
                      </DropdownMenuItem>
                    )}
                    {canSetDefault && (
                      <DropdownMenuItem
                        disabled={connection.needsReauth}
                        onSelect={() => void update(connection, "default")}
                      >
                        Set as default
                      </DropdownMenuItem>
                    )}
                    {canEdit && terms.reauthenticate && onAuthenticate ? (
                      <DropdownMenuItem
                        disabled={signInPending}
                        onSelect={() =>
                          void onAuthenticate({
                            kind: "replace",
                            credentialId: connection.connectionId,
                          })
                        }
                      >
                        {terms.reauthenticate}
                      </DropdownMenuItem>
                    ) : null}
                    {operations.length > 0 && <DropdownMenuSeparator />}
                    {operations.map((operation) => (
                      <DropdownMenuItem
                        key={operation}
                        onSelect={() =>
                          setPending({
                            connectionId: connection.connectionId,
                            operation,
                            name: connectionLabels(connections)[index],
                          })
                        }
                      >
                        {sharingActionLabel(operation)}
                      </DropdownMenuItem>
                    ))}
                    {operations.length > 0 && <DropdownMenuSeparator />}
                    {canEdit && (
                      <DropdownMenuItem
                        className="text-destructive focus:text-destructive"
                        onSelect={() => setRemoving(connection)}
                      >
                        Remove
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </div>
          );
        })}
      </div>

      {/* Hidden until the list answers: adding depends on the server's mode. */}
      {shared !== undefined && canAdd && onAuthenticate && (
        <>
          <button
            type="button"
            disabled={busy || signInPending || atAccountLimit}
            aria-describedby={fullNote ? limitNoteId : undefined}
            onClick={() => void onAuthenticate({ kind: "add" })}
            className="flex w-full items-center gap-3 rounded-lg px-1 py-1.5 text-left hover:bg-accent disabled:pointer-events-none disabled:opacity-50"
          >
            <span
              aria-hidden
              className="flex size-8 shrink-0 items-center justify-center rounded-full border border-dashed border-border text-muted-foreground"
            >
              <Plus className="size-4" />
            </span>
            <span className="text-sm text-foreground">
              {connections.length
                ? "Connect another account"
                : "Connect an account"}
            </span>
          </button>
          {fullNote ? (
            <p id={limitNoteId} className="text-xs text-muted-foreground">
              {fullNote}
            </p>
          ) : null}
        </>
      )}

      {pending && onSharingChange && (
        <SignInSharingControl
          {...pending}
          onChange={onSharingChange}
          onClose={() => setPending(undefined)}
        />
      )}

      <AlertDialog
        open={!!removing}
        onOpenChange={(open) => {
          if (!open) setRemoving(undefined);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this account?</AlertDialogTitle>
            <AlertDialogDescription>
              {terms.removeBody}
              {(removing?.access === "project" ||
                removing?.access === "sharedByYou") &&
                " Members will lose access and evals that use this account will need another one."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (removing) void update(removing, "delete");
                setRemoving(undefined);
              }}
            >
              Remove account
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
