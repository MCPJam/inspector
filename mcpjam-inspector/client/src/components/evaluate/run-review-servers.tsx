import { type ReactNode, useRef, useState } from "react";
import { MoreVertical, Plug, Settings2 } from "lucide-react";
import { describeError } from "@mcpjam/sdk/browser";
import { Button } from "@mcpjam/design-system/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@mcpjam/design-system/dropdown-menu";
import { navigateApp, routePaths } from "@/lib/app-navigation";
import { useAppRouteContext } from "@/lib/app-route-context";
import type { EvalServerConnectionError } from "@/lib/eval-launch-reason";
import type { ServerWithName } from "@/hooks/use-app-state";
import { ServerLabel } from "../evals/account-picker";
import { PreflightNotice } from "./preflight-notice";
import type { ServerConfigurationTarget } from "./run-review-server-configuration";
import type { RunPreflightState } from "./suite-run-preflight";

export function RunReviewServers({
  preflight,
  suiteSettingsAction,
  launchFailure,
  disabled,
  onConnectingChange,
  onConfigure,
  onRetry,
}: {
  preflight?: RunPreflightState;
  suiteSettingsAction?: ReactNode;
  launchFailure?: EvalServerConnectionError | null;
  disabled: boolean;
  onConnectingChange: (connecting: boolean) => void;
  onConfigure?: (target: ServerConfigurationTarget) => void;
  onRetry?: (name: string) => void;
}) {
  const menuTriggers = useRef(new Map<string, HTMLButtonElement>());
  const pendingConfiguration = useRef<ServerConfigurationTarget | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [failures, setFailures] = useState<Map<string, {
    message: string;
    reconnect: boolean;
  }>>(new Map());
  const route = useAppRouteContext();
  const serverConfigs: Record<string, ServerWithName> | undefined =
    route?.displayServerConfigs;
  const connect = preflight?.connect;

  const connectServer = async (
    name: string,
    ref: string,
    reconnect = false,
  ) => {
    if (!connect || connecting !== null) return;
    setConnecting(name);
    onConnectingChange(true);
    let message: string | null;
    try {
      message = reconnect
        ? await connect(ref, { reconnect: true })
        : await connect(ref);
    } catch (error) {
      const { slug } = describeError(error);
      console.warn("[Set up run] Connect failed.", slug);
      message =
        slug === "auth/consent_required"
          ? `Reauthenticate ${name} to continue.`
          : `Couldn't connect to ${name}. Check that the server is running.`;
    } finally {
      onRetry?.(name);
      setConnecting(null);
      onConnectingChange(false);
    }
    setFailures((previous) => {
      const updated = new Map(previous);
      if (message) updated.set(name, { message, reconnect });
      else updated.delete(name);
      return updated;
    });
  };

  const rows = (preflight?.serverNames ?? []).map((name) => ({
    name,
    connection: preflight?.serverConnection?.(name),
  }));
  const launchFailures = new Map(
    launchFailure?.serverRefs.map((ref) => [preflight?.serverName(ref), ref]),
  );
  const actionsDisabled = disabled || connecting !== null;

  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-center gap-2" data-testid="run-review-servers">
        {rows.map(({ name, connection }) => {
          const server = onConfigure ? serverConfigs?.[name] : undefined;
          if (!server && !(connection && connect)) {
            return <ServerLabel key={name} name={name} />;
          }
          return (
            <DropdownMenu key={name} modal={false}>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-w-0"
                  ref={(button) => {
                    if (button) menuTriggers.current.set(name, button);
                    else menuTriggers.current.delete(name);
                  }}
                  disabled={actionsDisabled}
                  aria-label={`Actions for ${name}`}
                  aria-busy={connecting === name}
                >
                  <ServerLabel className="text-current" name={name} />
                  <MoreVertical aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                onCloseAutoFocus={(event) => {
                  const target = pendingConfiguration.current;
                  if (!target) return;
                  pendingConfiguration.current = null;
                  // Transfer focus straight from the menu to Configure.
                  event.preventDefault();
                  onConfigure?.(target);
                }}
              >
                {connection && connect && (
                  <DropdownMenuItem
                    onSelect={() => void connectServer(name, name, connection.connected)}
                  >
                    <Plug aria-hidden />
                    {connection.connected ? "Reconnect" : "Connect"}
                  </DropdownMenuItem>
                )}
                {server && (
                  <DropdownMenuItem
                    onSelect={() => {
                      pendingConfiguration.current = {
                        server,
                        serverId: connection?.serverId,
                        trigger: menuTriggers.current.get(name) ?? null,
                      };
                    }}
                  >
                    <Settings2 aria-hidden />
                    Configure
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          );
        })}
        {suiteSettingsAction}
      </div>
      {rows.map(({ name, connection }) => {
        const failedRef = launchFailures.get(name);
        const failure = failures.get(name);
        const manualMessage =
          failure && (!connection?.connected || failure.reconnect)
            ? failure.message
            : null;
        if (!manualMessage && !failedRef) return null;
        // A hosted launch uses a fresh connection, so its refusal can arrive
        // even when the browser already has a connection.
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
                  } else {
                    navigateApp(routePaths.servers);
                  }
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
            <div
              role="alert"
              ref={
                failedRef && failedRef === launchFailure?.serverRefs[0]
                  ? revealLaunchFailure
                  : undefined
              }
            >
              <p>{manualMessage ?? launchFailure?.message}</p>
            </div>
          </PreflightNotice>
        );
      })}
    </div>
  );
}

function revealLaunchFailure(alert: HTMLDivElement | null) {
  alert?.scrollIntoView({ block: "center" });
}
