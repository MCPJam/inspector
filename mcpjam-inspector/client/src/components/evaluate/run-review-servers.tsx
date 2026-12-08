import { useState } from "react";
import { Button } from "@mcpjam/design-system/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@mcpjam/design-system/dropdown-menu";
import { navigateApp, routePaths } from "@/lib/app-navigation";
import { ServerLabel } from "../evals/account-picker";
import { PreflightNotice } from "./preflight-notice";
import type { RunPreflightState } from "./suite-run-preflight";

export function RunReviewServers({
  preflight,
  disabled,
  onConnectingChange,
}: {
  preflight: RunPreflightState;
  disabled: boolean;
  onConnectingChange: (connecting: boolean) => void;
}) {
  const [connecting, setConnecting] = useState<string | null>(null);
  const [failure, setFailure] = useState<{
    ref: string;
    message: string;
  } | null>(null);
  const { connect, disconnected, serverName, serverNames } = preflight;

  const connectServer = async (ref: string) => {
    if (!connect || connecting !== null) return;
    setConnecting(ref);
    onConnectingChange(true);
    setFailure(null);
    try {
      const message = await connect(ref);
      if (message) setFailure({ ref, message });
    } catch (error) {
      console.warn("[Set up run] Connect failed.", error);
      setFailure({ ref, message: `Couldn't connect to ${serverName(ref)}.` });
    } finally {
      setConnecting(null);
      onConnectingChange(false);
    }
  };

  const showFailure =
    failure &&
    disconnected.includes(failure.ref) &&
    serverNames?.includes(serverName(failure.ref));

  return (
    <div className="min-w-0 flex-1 space-y-2" data-testid="run-review-servers">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {serverNames?.map((name, index) => {
          const refs = disconnected.filter((ref) => serverName(ref) === name);
          const ref = refs.length === 1 && connect ? refs[0] : undefined;
          return (
            <span key={name} className="inline-flex min-w-0 items-center gap-2">
              {index > 0 && (
                <span aria-hidden className="text-muted-foreground">·</span>
              )}
              {ref === undefined ? (
                <ServerLabel name={name} />
              ) : (
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 min-w-0 px-1"
                      disabled={disabled}
                      aria-busy={connecting === ref}
                    >
                      <ServerLabel name={name} />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    <DropdownMenuItem
                      disabled={connecting !== null}
                      onSelect={() => void connectServer(ref)}
                    >
                      Connect
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </span>
          );
        })}
      </div>
      {showFailure && (
        <PreflightNotice
          tone="error"
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => navigateApp(routePaths.servers)}
            >
              Open Servers
            </Button>
          }
        >
          <p role="alert">{failure.message}</p>
        </PreflightNotice>
      )}
    </div>
  );
}
