import { Button } from "@mcpjam/design-system/button";
import { usePendingSignIns } from "@/lib/oauth/sign-in-claims";

/** Ends this tab's sign-in before its answer arrives. */
export function CancelSignInButton({
  serverName,
  onCancel,
}: {
  serverName: string;
  onCancel: (serverName: string) => void;
}) {
  const pending = usePendingSignIns()(serverName);
  // Canceling disconnects the server, which adding an account must not do.
  if (!pending || pending.fromAnotherTab || pending.keepsConnection)
    return null;
  if (pending.phase !== "opening" && pending.phase !== "browser") return null;
  return (
    <Button
      data-server-card-context-menu-exempt
      variant="ghost"
      size="sm"
      aria-label={`Cancel connecting to ${serverName}`}
      onClick={() => onCancel(serverName)}
      className="h-6 px-2 text-[11px]"
    >
      Cancel
    </Button>
  );
}
