export type ConnectionIntent =
  { kind: "add" } | { kind: "replace"; credentialId: string };
/**
 * The backend's caps on one server's accounts (`lib/connectionProfile.ts`):
 * accounts that hold a token, and every row counting the ones that need
 * reconnecting. The backend refuses past its own caps, so it raises them first.
 */
export const MAX_LIVE_ACCOUNTS_PER_SERVER = 16;
export const MAX_ACCOUNT_ROWS_PER_SERVER = MAX_LIVE_ACCOUNTS_PER_SERVER * 2;
export interface OAuthConnection {
  connectionId: string;
  access?: "personal" | "sharedByYou" | "shared" | "project";
  canShare?: boolean;
  /**
   * The N in "Account N", stored when the account was connected, so a default
   * switch or a removal never renames the others. Absent from older backends.
   */
  accountNumber?: number;
  label?: string;
  profile?: {
    id: string;
    name?: string;
    email?: string;
    nickname?: string;
    capturedAt?: number;
  };
  isDefault: boolean;
  /** Used until the account list changes or the member saves a preference. */
  automaticDefault?: boolean;
  needsReauth?: boolean;
  authorizedAt?: number;
  expiresAt?: number;
  /** A shared or API-uploaded account, whose tokens are never revealed. */
  hostedOnly?: boolean;
}
export function connectionAccessLabel(access: OAuthConnection["access"]) {
  switch (access) {
    case "personal":
      return "Personal";
    case "sharedByYou":
      return "Shared by you";
    case "shared":
    case "project":
      return "Shared with project";
  }
}

export interface AuthorizedOAuthConnection extends OAuthConnection {
  /**
   * The backend's name for the account when it was asked for an account set:
   * no email, and numbered over the person's whole list for that server.
   */
  displayName?: string;
  /** Canonical per-account timestamp, including the legacy createdAt fallback. */
  credentialAuthorizedAt?: number;
  accessToken?: string | null;
  /** Origins `accessToken` may be sent to; absent from older backends. */
  boundOrigins?: string[];
  /** Absent: the person's own sign-in. */
  accountKind?: "shared" | "uploaded";
  accountUploaded?: boolean;
  /**
   * Sent to a local app in place of `accessToken`: the token stays in MCPJam,
   * and the app connects through the hosted app. Decided per account: one
   * server can hold the person's own sign-in next to a teammate's shared one.
   */
  delivery?: "hosted_proxy";
  unavailableReason?: string;
  /**
   * Built by the Inspector from the authorize result's default credential, not
   * listed by the backend (it lists accounts only when there are two or more).
   * The server's only login, so nothing on the wire names it.
   */
  implicit?: true;
}
export interface ConnectionLabelOptions {
  /**
   * For names other people read, such as eval runs a teammate opens: skip the
   * profile email, and any rename or profile name that is an address.
   */
  withoutEmail?: boolean;
}
export function connectionLabel(
  c: OAuthConnection,
  index = 0,
  options?: ConnectionLabelOptions,
): string {
  const usable = (value?: string) =>
    value && !(options?.withoutEmail && value.includes("@"))
      ? value
      : undefined;
  return (
    usable(c.label) ||
    (options?.withoutEmail ? undefined : c.profile?.email) ||
    usable(c.profile?.name) ||
    usable(c.profile?.nickname) ||
    `Account ${c.accountNumber ?? index + 1}`
  );
}

/**
 * Labels for a whole group, guaranteed distinct.
 *
 * `connectionLabel` alone is email-first, and the case multi-account exists
 * for — one person, two workspaces on one provider — is exactly the case where
 * every account carries the SAME email. Two identical strings in a tool
 * description leave the model nothing to choose on but an opaque id, so a
 * collision is qualified with whatever actually differs.
 */
export function connectionLabels(
  connections: readonly OAuthConnection[],
  options?: ConnectionLabelOptions,
): string[] {
  const base = connections.map((c, index) =>
    connectionLabel(c, index, options),
  );
  const seen = new Map<string, number>();
  for (const label of base) seen.set(label, (seen.get(label) ?? 0) + 1);

  // A longer name must not repeat one that another account already has.
  const taken = new Set(base);
  return connections.map((c, index) => {
    if ((seen.get(base[index]) ?? 0) < 2) return base[index];
    const qualifiers = [
      c.profile?.name,
      c.profile?.nickname,
      c.connectionId.slice(-6),
    ];
    for (const qualifier of qualifiers) {
      if (!qualifier || qualifier === base[index]) continue;
      if (options?.withoutEmail && qualifier.includes("@")) continue;
      const candidate = `${base[index]} (${qualifier})`;
      if (taken.has(candidate)) continue;
      taken.add(candidate);
      return candidate;
    }
    // A custom label can even spell out the full id.
    const full = `${base[index]} (${c.connectionId})`;
    let fallback = full;
    for (let suffix = 2; taken.has(fallback); suffix++) {
      fallback = `${full} ${suffix}`;
    }
    taken.add(fallback);
    return fallback;
  });
}
