import { UserRound } from "lucide-react";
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
      <div className="space-y-2">
        <h1 className="break-words text-2xl font-semibold tracking-tight">
          {state.status === "awaiting_project"
            ? "Choose a project"
            : state.status === "awaiting_authorization"
              ? `Authorize ${name ?? "your server"}`
              : state.status === "ready"
                ? `${name ?? "Your server"} is connected`
                : `Connect ${name ?? "a server"} to MCPJam`}
        </h1>
        {state.status === "awaiting_project" && (
          <p className="break-words text-sm text-foreground/80">
            Save {name ?? "this server"} in MCPJam.
          </p>
        )}
        {!state.isGuestOwner && email && (
          <div className="flex items-start gap-2 text-sm text-foreground/80">
            <UserRound className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <p className="min-w-0 break-words">
              Signed in to MCPJam as{" "}
              <span className="font-medium text-foreground">{email}</span>
            </p>
          </div>
        )}
        {state.isGuestOwner && (
          <p className="text-sm text-foreground/80">Guest connection</p>
        )}
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer font-medium">
          Connection details
        </summary>
        <div className="space-y-2 pt-3">
          <p className="break-words font-medium">{name ?? "MCP server"}</p>
          <p className="break-all font-mono text-xs text-foreground/80">
            {state.displayUrl}
          </p>
          {state.hasQuery && (
            <p className="text-xs text-foreground/80">
              Query values are hidden to protect credentials.
            </p>
          )}
        </div>
      </details>
    </>
  );
}
