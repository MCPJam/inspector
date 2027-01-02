import { Loader2, TriangleAlert, X } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@mcpjam/design-system/cn";
import type { WebClientSendGate } from "@/hooks/use-web-client-send-gate";
import { webClientSite } from "@/lib/web-accounts/clients";
import { localSendWaitLine } from "@/lib/web-accounts/local-send-gate";
import type { WebClientVendor } from "@/shared/web-clients";

type Action = { label: string; onClick: () => void; primary?: boolean };

/**
 * Above the composer while a prompt to Claude web or ChatGPT web waits on
 * this computer, or after one came back: what it waits for, or why it
 * didn't go.
 */
export function WebClientWaitingLine({
  vendor,
  gate,
}: {
  vendor: WebClientVendor | undefined;
  gate: Pick<
    WebClientSendGate,
    | "waiting"
    | "parked"
    | "notice"
    | "dismissNotice"
    | "sendParked"
    | "cancel"
    | "showSignInWindow"
  >;
}) {
  if (!vendor) return null;
  const cancel: Action = { label: "Cancel", onClick: gate.cancel };
  let line: {
    text: string;
    kind: "waiting" | "parked" | "notice";
    actions: Action[];
  };
  // It settled while another chat was open, so it waits for a person here.
  if (gate.parked)
    line =
      gate.parked.kind === "send"
        ? {
            kind: "parked",
            text: `Signed in to ${webClientSite(vendor)}. Your message is ready to send.`,
            actions: [
              { label: "Send", onClick: gate.sendParked, primary: true },
              cancel,
            ],
          }
        : {
            kind: "notice",
            text: gate.parked.message,
            actions: [{ label: "Edit message", onClick: gate.sendParked }],
          };
  else if (gate.waiting)
    line = {
      kind: "waiting",
      text: localSendWaitLine(vendor, gate.waiting),
      actions:
        gate.waiting.phase === "signing_in"
          ? [
              { label: "Show sign-in window", onClick: gate.showSignInWindow },
              cancel,
            ]
          : [cancel],
    };
  else if (gate.notice)
    line = { kind: "notice", text: gate.notice, actions: [] };
  else return null;

  return (
    <div
      role={line.kind === "notice" ? "alert" : "status"}
      data-testid={`web-client-${line.kind}-line`}
      className={cn(
        "flex flex-wrap items-center gap-2 rounded-xl px-3 py-2 text-xs text-foreground",
        line.kind === "notice"
          ? "bg-destructive/10"
          : "border border-border bg-background",
      )}
    >
      {line.kind === "waiting" ? (
        <Loader2
          className="size-3.5 shrink-0 animate-spin text-muted-foreground"
          aria-hidden
        />
      ) : line.kind === "notice" ? (
        <TriangleAlert
          className="size-3.5 shrink-0 text-destructive"
          aria-hidden
        />
      ) : null}
      <span className="min-w-0 flex-1">{line.text}</span>
      {line.actions.map((action) => (
        <Button
          key={action.label}
          type="button"
          size="sm"
          variant={action.primary ? "default" : "ghost"}
          className="h-6 px-2 text-xs"
          onClick={action.onClick}
        >
          {action.label}
        </Button>
      ))}
      {line.kind === "notice" && !gate.parked ? (
        <button
          type="button"
          aria-label="Dismiss"
          className="shrink-0 rounded-md p-0.5 text-muted-foreground hover:bg-accent/60 hover:text-foreground"
          onClick={gate.dismissNotice}
        >
          <X className="size-3.5" aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
