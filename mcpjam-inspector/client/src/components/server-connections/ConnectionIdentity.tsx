import { ArrowRight, CircleCheck, Server } from "lucide-react";
import type { HandoffState } from "./handoff-api";

/** Only rendered after the continuation cookie has opened the request. */
export function ConnectionIdentity({
  state,
  email,
  continuing = false,
}: {
  state: HandoffState;
  email: string | null;
  continuing?: boolean;
}) {
  const name = state.requestedName ?? state.serverName;
  const host = new URL(state.displayUrl).host;
  const showAccount =
    state.status !== "awaiting_project" && state.status !== "ready";

  return (
    <>
      {state.status === "ready" && (
        <div className="flex size-14 items-center justify-center rounded-full bg-success/10">
          <CircleCheck
            className="size-8 text-success brightness-75 dark:brightness-100"
            aria-label="Connected"
          />
        </div>
      )}
      {state.status !== "ready" && (
        <div className="flex items-center gap-3">
          <img src="/mcp_jam.svg" alt="MCPJam" className="size-10" />
          <ArrowRight
            className="size-4 text-muted-foreground"
            aria-hidden="true"
          />
          {host === "mcp.notion.com" ? (
            <img
              src="/notion_logo.png"
              alt="Notion"
              className="size-10 rounded-md"
            />
          ) : (
            <Server
              className="size-10 text-foreground/80"
              aria-label="MCP server"
            />
          )}
        </div>
      )}
      <div className="space-y-2">
        <h1 className="break-words text-2xl font-semibold tracking-tight">
          {state.status === "awaiting_project"
            ? "Choose a project"
            : state.status === "awaiting_authorization" && !continuing
              ? `Authorize ${name ?? "your server"}`
              : state.status === "ready"
                ? `${name ?? "Your server"} is connected`
                : state.live
                  ? `Connecting ${name ?? "your server"}`
                  : "Connection request ended"}
        </h1>
        {state.status === "awaiting_project" && (
          <div className="space-y-2 break-words text-sm text-foreground/80">
            <p>Save {name ?? "this server"} in MCPJam.</p>
            <p>
              If authorization is needed, you’ll review what MCPJam is asking to
              access on {name ?? "this server"} and decide whether to allow it.
            </p>
          </div>
        )}
        {showAccount && !state.isGuestOwner && email && (
          <p className="break-words pt-2 text-sm text-foreground/80">
            Signed in as{" "}
            <span className="font-medium text-foreground">{email}</span>.
          </p>
        )}
        {showAccount && state.isGuestOwner && (
          <p className="text-sm text-foreground/80">Guest connection</p>
        )}
      </div>
    </>
  );
}

/** Optional endpoint verification at the provider decision, below actions. */
export function ConnectionDetails({ state }: { state: HandoffState }) {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer font-medium">
        Connection details
      </summary>
      <div className="space-y-2 pt-3">
        <p className="break-words font-medium">
          {state.requestedName ?? state.serverName ?? "MCP server"}
        </p>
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
  );
}
