import { Link2, Server, UserRound } from "lucide-react";
import type { HandoffState } from "./handoff-api";

/** Only rendered after the continuation cookie has opened the request. */
export function ConnectionIdentity({
  state,
  email,
}: {
  state: HandoffState;
  email: string | null;
}) {
  const name = state.requestedName ?? state.serverName;

  return (
    <>
      <div className="flex items-center gap-3" aria-hidden="true">
        <img src="/mcp_jam.svg" alt="" className="size-12" />
        <Link2 className="size-4 text-muted-foreground" />
        <span className="flex size-12 items-center justify-center rounded-xl border bg-muted text-muted-foreground">
          <Server className="size-6" />
        </span>
      </div>
      <div className="space-y-2">
        <h1 className="break-words text-2xl font-semibold tracking-tight">
          {state.status === "ready"
            ? `${name ?? "Your server"} is connected`
            : `Connect ${name ?? "a server"} to MCPJam`}
        </h1>
        {!state.isGuestOwner && email && (
          <div className="flex items-start gap-2 text-sm text-muted-foreground">
            <UserRound className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p className="min-w-0 break-words">
              Signed in to MCPJam as{" "}
              <span className="font-medium text-foreground">{email}</span>
            </p>
          </div>
        )}
        {state.isGuestOwner && (
          <p className="text-sm text-muted-foreground">Guest connection</p>
        )}
      </div>
      <div className="space-y-2 rounded-lg border p-4">
        <p className="text-xs text-muted-foreground">MCP server</p>
        <p className="break-words text-sm font-medium">{name ?? "MCP server"}</p>
        <p className="break-all font-mono text-xs text-muted-foreground">
          {state.displayUrl}
        </p>
        {state.hasQuery && (
          <p className="text-xs text-muted-foreground">
            Query values are hidden because they may contain credentials.
          </p>
        )}
      </div>
    </>
  );
}
