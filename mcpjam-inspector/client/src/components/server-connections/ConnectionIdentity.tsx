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
  const host = URL.canParse(state.displayUrl)
    ? new URL(state.displayUrl).host
    : null;

  return (
    <>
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
      <div className="space-y-2">
        {state.status === "ready" && (
          <div className="mb-4 flex size-14 items-center justify-center rounded-full bg-success/10">
            <CircleCheck
              className="size-8 text-success brightness-75 dark:brightness-100"
              aria-label="Connected"
            />
          </div>
        )}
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
        {(state.status === "awaiting_project" ||
          (!state.isGuestOwner && email)) && (
          <p className="break-words text-sm text-foreground/80">
            {state.status === "awaiting_project" &&
              `Save ${name ?? "this server"} in MCPJam. `}
            {!state.isGuestOwner && email && (
              <>
                Signed in as{" "}
                <span className="font-medium text-foreground">{email}</span>.
              </>
            )}
          </p>
        )}
        {state.isGuestOwner && (
          <p className="text-sm text-foreground/80">Guest connection</p>
        )}
        {host && <p className="break-all text-sm font-medium">{host}</p>}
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
