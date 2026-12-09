import { useMemo, useState } from "react";
import { useQueries } from "convex/react";
import { makeFunctionReference } from "convex/server";
import type { RunsAsEntry } from "@/lib/evals/eval-accounts";
import { getClimb, type ClimbDetail } from "./climb-api";

/** The viewer's own sign-in to the mock: the one MCPJam's hosted runs use. */
export type YourMockSignIn = {
  state: "live" | "none" | "ended";
  identity?: { kind: string; name: string; email?: string };
  /** Scopes the head version needs that the sign-in does not grant. */
  missingScopes: string[];
  /** The real-server account live calls use, when the mock makes live calls. */
  realAccount?: {
    name: string | null;
    serverName: string;
    state: "ok" | "removed" | "needs-reconnect" | "none";
  };
  endedReason?: string;
  lastUsedAt?: number;
};

/** How the mock's head version asks for sign-in, as `climbs:get` sends it. */
export type ClimbMockSignIn = {
  ask: "on-connect" | "when-needed";
  challenge: "http" | "tool-result";
  scopes: { name: string; description: string; implies: string[] }[];
  tools: { name: string; rule: "public" | string[] }[];
  registration: {
    dynamic: boolean;
    clientIdMetadataDocuments: boolean;
    preregistered: { clientId: string; name?: string }[];
  };
  tokens: {
    accessTokenSeconds: number;
    refreshTokens: boolean;
    refreshTokenDays: number;
  };
  /** Where each copied value came from, by its path in the section. */
  sources: Record<string, string>;
  notMocked: string[];
  faultsOn: string[];
  differsFromBaseline: boolean;
  liveCallTools: string[];
  yours: YourMockSignIn;
};

export type ClimbMock = {
  id: string;
  name: string;
  headVersion: number;
  /** Absent when the mock asks for no sign-in. */
  signIn?: ClimbMockSignIn;
};

/** One sign-in to the mock, as `mockSignIn:listMockSignIns` returns it. */
export type MockSignInRow = {
  id: string;
  mine: boolean;
  /** The sign-in MCPJam's hosted credential uses: the one rounds run on. */
  runSignIn: boolean;
  person: { name: string };
  identity: { name?: string; email?: string; subject: string };
  realAccount?: { name: string; state: "ok" | "needs-reconnect" | "removed" };
  client: { id: string; name?: string };
  scopes: string[];
  createdAt: number;
  lastUsedAt?: number;
  lastRefusal?: { at: number; error: string; fault?: string };
  endedAt?: number;
  endedReason?: string;
};

export type MockSignIns = { canEndOthers: boolean; signIns: MockSignInRow[] };

export const listMockSignIns = makeFunctionReference<
  "query",
  { mockId: string },
  MockSignIns
>("mockSignIn:listMockSignIns");

export const endMockSignIn = makeFunctionReference<
  "mutation",
  { signInId: string },
  { ended: true; signInId: string }
>("mockSignIn:endMockSignIn");

export const expireMockSignIn = makeFunctionReference<
  "mutation",
  { signInId: string },
  { expired: true; signInId: string }
>("mockSignIn:expireMockSignIn");

/** A mock that asks for sign-in, with what the page knows about it. */
export type SignInRead =
  | { status: "loading" }
  | { status: "error"; error: Error; retry: () => void }
  | {
      status: "ready";
      mock: ClimbMock & { signIn: ClimbMockSignIn };
      /** Undefined while loading, null when the list couldn't be read. */
      list: MockSignIns | null | undefined;
    };

/**
 * The mock the climb page shows sign-in for: the one in the agent's link,
 * read on its own so a bad link fails only this part, else the latest
 * round's from the page's own read. Null when it asks for no sign-in.
 */
export function useClimbSignIn(
  climbId: string,
  linkMockId: string | undefined,
  detail: ClimbDetail | undefined,
): SignInRead | null {
  const [attempt, setAttempt] = useState(0);
  // The page drops the link's mock from its address after sign-in; keep
  // showing that mock, which before the first round no round names.
  const [kept, setKept] = useState(linkMockId);
  if (linkMockId && linkMockId !== kept) setKept(linkMockId);
  const mockId = linkMockId ?? kept;
  const linkQueries = useMemo(
    (): Parameters<typeof useQueries>[0] =>
      mockId
        ? {
            [`read${attempt}`]: {
              query: getClimb,
              args: { climbId, mockId },
            },
          }
        : {},
    [climbId, mockId, attempt],
  );
  const linked = useQueries(linkQueries)[`read${attempt}`] as
    ClimbDetail | Error | undefined;
  const mock = mockId
    ? linked instanceof Error
      ? undefined
      : linked?.mock
    : detail?.mock;
  const signIn = mock?.signIn;
  const listMockId = signIn ? mock?.id : undefined;
  const listQueries = useMemo(
    (): Parameters<typeof useQueries>[0] =>
      listMockId
        ? { list: { query: listMockSignIns, args: { mockId: listMockId } } }
        : {},
    [listMockId],
  );
  const list = useQueries(listQueries).list as MockSignIns | Error | undefined;
  if (linked instanceof Error) {
    return {
      status: "error",
      error: linked,
      retry: () => setAttempt((n) => n + 1),
    };
  }
  if (mockId && linked === undefined) return { status: "loading" };
  if (!mock || !signIn) return null;
  return {
    status: "ready",
    mock: { ...mock, signIn },
    list: list instanceof Error ? null : list,
  };
}

/** Each reason rounds can't run, in the order the page shows them. */
export type Blocker =
  | { kind: "sign-in"; fromAgent: boolean }
  | { kind: "ended"; reason?: string; at?: number }
  | { kind: "missing-scopes"; scopes: string[] }
  | { kind: "account-removed"; server: string; account: string | null }
  | { kind: "account-reconnect"; server: string; account: string }
  | { kind: "no-account"; server: string }
  | { kind: "fault"; fault: string; refused?: { client: string; at: number } };

/** The name a sign-in's client goes by. MCPJam's own reads as its runs. */
export function clientName(row: MockSignInRow): string {
  return row.runSignIn ? "MCPJam runs" : (row.client.name ?? row.client.id);
}

export function blockersOf(
  signIn: ClimbMockSignIn,
  list: MockSignIns | null | undefined,
  fromAgent: boolean,
): Blocker[] {
  const { yours } = signIn;
  const mine = list?.signIns.filter((row) => row.mine) ?? [];
  const blockers: Blocker[] = [];
  if (yours.state === "none") blockers.push({ kind: "sign-in", fromAgent });
  if (yours.state === "ended") {
    const row = mine.find((r) => r.runSignIn);
    blockers.push({
      kind: "ended",
      reason: yours.endedReason,
      at: row?.endedAt ?? row?.lastRefusal?.at,
    });
  }
  if (yours.state === "live") {
    if (yours.missingScopes.length) {
      blockers.push({ kind: "missing-scopes", scopes: yours.missingScopes });
    }
    const account = yours.realAccount;
    const server = account?.serverName ?? "";
    if (account?.state === "none")
      blockers.push({ kind: "no-account", server });
    if (account?.state === "removed") {
      blockers.push({ kind: "account-removed", server, account: account.name });
    }
    if (account?.state === "needs-reconnect" && account.name) {
      blockers.push({
        kind: "account-reconnect",
        server,
        account: account.name,
      });
    }
  }
  for (const fault of signIn.faultsOn) {
    const row = mine.find((r) => r.lastRefusal?.fault === fault);
    blockers.push({
      kind: "fault",
      fault,
      ...(row?.lastRefusal && {
        refused: { client: clientName(row), at: row.lastRefusal.at },
      }),
    });
  }
  return blockers;
}

/**
 * Runs as: the identity on the mock, then the account its live calls use on
 * the real server. A removed or missing account is left out; its notice
 * names it.
 */
export function runsAsEntries(
  mock: ClimbMock,
  realServerId: string,
): RunsAsEntry[] {
  const { identity, realAccount } = mock.signIn?.yours ?? {};
  if (!identity) return [];
  const entries: RunsAsEntry[] = [
    {
      serverId: mock.id,
      serverName: mock.name,
      accounts: [{ name: identity.name, needsReauth: false }],
    },
  ];
  if (
    realAccount?.name &&
    ["ok", "needs-reconnect"].includes(realAccount.state)
  ) {
    entries.push({
      serverId: realServerId,
      serverName: realAccount.serverName,
      accounts: [
        {
          name: realAccount.name,
          needsReauth: realAccount.state === "needs-reconnect",
        },
      ],
    });
  }
  return entries;
}

/** The CLI command that turns every fault of the mock's head version off. */
export function faultsOffCommand(projectId: string, mock: ClimbMock): string {
  return `mcpjam cloud mocks patch --project ${projectId} --mock ${mock.id} \\
  --expected-version ${mock.headVersion} --path auth.faults --value '[]'`;
}
