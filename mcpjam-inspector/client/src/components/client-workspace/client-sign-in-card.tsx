import { useState } from "react";
import { Loader2, LogIn } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import type { PendingItem } from "@/shared/client-session/types";

type SignIn = Extract<PendingItem, { kind: "sign-in" }>;

/**
 * A server in the chat asks the person to sign in, drawn as the chat's own
 * sign-in card draws it. The conversation stays open around it: Not now puts
 * the sign-in off, and the person can keep chatting.
 */
export function ClientSignInCard({
  item,
  onAction,
}: {
  item: SignIn;
  /** Resolves false when the answer wasn't taken, so it can be given again. */
  onAction: (action: "open" | "dismiss") => Promise<boolean>;
}) {
  const [answered, setAnswered] = useState(false);
  const name = item.serverName ?? item.serverId;
  const busy = answered || item.connecting === true;
  const answer = (action: "open" | "dismiss") => {
    setAnswered(true);
    void onAction(action).then((taken) => {
      if (!taken) setAnswered(false);
    });
  };
  return (
    <div
      role="region"
      aria-label={`Sign in to ${name}`}
      className="rounded-lg border border-border border-l-2 border-l-primary bg-card p-4 text-card-foreground"
    >
      <div className="flex items-start gap-3">
        <LogIn
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
        />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="text-sm font-medium break-words">
            {name} needs you to sign in.
          </p>
          <p className="text-xs text-muted-foreground">
            {item.connecting
              ? "Opening sign-in…"
              : (item.failure ??
                "You'll come back to this conversation after you sign in.")}
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 pl-7">
        <Button size="sm" disabled={busy} onClick={() => answer("open")}>
          {item.connecting ? (
            <Loader2 aria-hidden className="animate-spin" />
          ) : null}
          {item.failure ? "Try again" : "Connect"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => answer("dismiss")}
        >
          Not now
        </Button>
      </div>
    </div>
  );
}
