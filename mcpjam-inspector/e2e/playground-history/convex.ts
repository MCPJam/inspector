import type { BrowserContext, WebSocketRoute } from "@playwright/test";
import type { AppFixture } from "../visual/app-network";

type Args = Record<string, unknown>;
type Query = { queryId: number; udfPath: string; args?: [Args?] };
/** A query's answer, or how to work it out from the query's arguments. */
export type Answer = unknown | ((args: Args) => unknown);

/**
 * A stand-in Convex socket for cases the shared visual fixture can't express:
 * answers that depend on a query's arguments, and answers that change while the
 * page is open. Register it after `prepareApp`; the latest route wins.
 */
export async function serveLiveConvex(
  context: BrowserContext,
  fixture: AppFixture & { queries: Record<string, Answer> },
  failures: string[],
) {
  const sockets = new Set<{ refresh: () => void }>();
  const calls: { path: string; args: Args }[] = [];
  const answer = ({ udfPath, args }: Query) => {
    if (!Object.hasOwn(fixture.queries, udfPath)) failures.push(`Query: ${udfPath}`);
    const value = fixture.queries[udfPath] ?? null;
    return typeof value === "function" ? value(args?.[0] ?? {}) : value;
  };
  const serve = (socket: WebSocketRoute) => {
    let version = { querySet: 0, identity: 0, ts: "AAAAAAAAAAA=" };
    const open = new Map<number, Query>();
    const updated = (query: Query) => ({
      type: "QueryUpdated",
      queryId: query.queryId,
      value: answer(query) ?? null,
      logLines: [],
      journal: null,
    });
    const transition = (next: typeof version, modifications: unknown[] = []) => {
      socket.send(
        JSON.stringify({ type: "Transition", startVersion: version, endVersion: next, modifications }),
      );
      version = next;
    };
    sockets.add({ refresh: () => transition({ ...version }, [...open.values()].map(updated)) });
    socket.onMessage((raw) => {
      const message = JSON.parse(raw.toString());
      if (message.type === "Authenticate") {
        transition({ ...version, identity: message.baseVersion + 1 });
      } else if (message.type === "ModifyQuerySet") {
        const modifications = message.modifications.map((change: Query & { type: string }) => {
          if (change.type === "Remove") {
            open.delete(change.queryId);
            return { type: "QueryRemoved", queryId: change.queryId };
          }
          open.set(change.queryId, change);
          return updated(change);
        });
        transition({ ...version, querySet: message.newVersion }, modifications);
      } else if (message.type === "Mutation" || message.type === "Action") {
        const known = message.type === "Mutation" ? fixture.mutations : fixture.actions;
        calls.push({ path: message.udfPath, args: message.args?.[0] ?? {} });
        if (message.udfPath !== "users:ensureUser" && !Object.hasOwn(known ?? {}, message.udfPath))
          failures.push(`${message.type}: ${message.udfPath}`);
        socket.send(
          JSON.stringify({
            type: `${message.type}Response`,
            requestId: message.requestId,
            success: true,
            result: known?.[message.udfPath] ?? null,
            ...(message.type === "Mutation" ? { ts: version.ts } : {}),
            logLines: [],
          }),
        );
        if (message.type === "Mutation") transition({ ...version });
      }
    });
  };
  await context.routeWebSocket(fixture.convexOrigin ? `${fixture.convexOrigin}/**` : "wss://visual.invalid/**", serve);
  return {
    calls,
    /** Answer every open query again, after a change to `fixture.queries`. */
    push: () => sockets.forEach((socket) => socket.refresh()),
  };
}
