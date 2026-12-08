import { useState } from "react";
import { MoreVertical, Settings2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Switch } from "@mcpjam/design-system/switch";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@mcpjam/design-system/dropdown-menu";
import { navigateApp, routePaths } from "@/lib/app-navigation";
import type { EvalServerConnectionError } from "@/lib/eval-launch-reason";
import { ServerLabel } from "../evals/account-picker";
import { PreflightNotice } from "./preflight-notice";
import type { RunPreflightState } from "./suite-run-preflight";

export function RunReviewServers({
  preflight,
  launchFailure,
  disabled,
  onConnectingChange,
  onRetry,
}: {
  preflight: RunPreflightState;
  launchFailure?: EvalServerConnectionError | null;
  disabled: boolean;
  onConnectingChange: (connecting: boolean) => void;
  onRetry?: (name: string) => void;
}) {
  const [connecting, setConnecting] = useState<string | null>(null);
  const [failure, setFailure] = useState<{
    name: string;
    message: string;
    reconnect: boolean;
  } | null>(null);
  const { connect, disconnect, serverConnection, serverName, serverNames } =
    preflight;

  const connectServer = async (
    name: string,
    ref: string,
    reconnect = false,
  ) => {
    if (!connect || connecting !== null) return;
    setConnecting(name);
    onConnectingChange(true);
    try {
      const message = reconnect
        ? await connect(ref, { reconnect: true })
        : await connect(ref);
      setFailure(message ? { name, message, reconnect } : null);
    } catch (error) {
      console.warn("[Set up run] Connect failed.", error);
      setFailure({ name, message: `Couldn't connect to ${name}.`, reconnect });
    } finally {
      onRetry?.(name);
      setConnecting(null);
      onConnectingChange(false);
    }
  };

  const rows = (serverNames ?? []).map((name) => ({
    name,
    connection: serverConnection?.(name),
  }));
  const launchFailures = new Map(
    launchFailure?.serverRefs.map((ref) => [serverName(ref), ref]),
  );
  const actionsDisabled = disabled || connecting !== null;

  return (
    <div className="min-w-0 flex-1 space-y-2" data-testid="run-review-servers">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {rows.map(({ name, connection }) => {
          const configurePath = connection?.configurePath;
          return (
            <div key={name} className="inline-flex min-w-0 items-center gap-2">
              <ServerLabel name={name} />
              {connection && connect && disconnect && (
                <Switch
                  checked={connection.connected}
                  disabled={actionsDisabled}
                  aria-label={`${name} connection`}
                  aria-busy={connecting === name}
                  onCheckedChange={(checked) => {
                    if (checked) {
                      void connectServer(name, name);
                    } else {
                      setFailure(null);
                      disconnect(name);
                    }
                  }}
                />
              )}
              {configurePath && (
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      disabled={actionsDisabled}
                      aria-label={`Actions for ${name}`}
                    >
                      <MoreVertical aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem
                      onSelect={() => navigateApp(configurePath)}
                    >
                      <Settings2 aria-hidden />
                      Configure
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          );
        })}
      </div>
      {rows.map(({ name, connection }) => {
        const failedRef = launchFailures.get(name);
        const manualMessage =
          failure?.name === name &&
          (!connection?.connected || failure.reconnect)
            ? failure.message
            : null;
        if (!manualMessage && !failedRef) return null;
        // A hosted launch uses a fresh connection, so its refusal can arrive
        // even when the browser's switch says it already has a connection.
        const canConnect = Boolean(connection && connect);
        return (
          <PreflightNotice
            key={name}
            tone="error"
            action={
              <Button
                variant="secondary"
                size="sm"
                disabled={actionsDisabled}
                onClick={() => {
                  if (canConnect) {
                    void connectServer(
                      name,
                      failedRef ?? name,
                      connection?.connected,
                    );
                  } else
                    navigateApp(
                      connection?.configurePath ?? routePaths.servers,
                    );
                }}
              >
                {connecting === name
                  ? "Connecting…"
                  : canConnect
                    ? "Connect"
                    : "Open Servers"}
              </Button>
            }
          >
            <div role="alert">
              <p>{manualMessage ?? `Couldn't connect to ${name}.`}</p>
              {failedRef && launchFailure?.detail && (
                <p>{launchFailure.detail}</p>
              )}
            </div>
          </PreflightNotice>
        );
      })}
    </div>
  );
}
