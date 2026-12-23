import { useState } from "react";
import { Alert, AlertDescription } from "@mcpjam/design-system/alert";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { Button } from "@mcpjam/design-system/button";
import { Checkbox } from "@mcpjam/design-system/checkbox";
import { AlertTriangle, Copy, FlaskConical, KeyRound } from "lucide-react";
import { scrubLogText } from "@/shared/log-scrubber";

export const TUNNEL_EXPLANATION_DISMISSED_KEY =
  "mcpjam_tunnel_explanation_dismissed";

interface TunnelExplanationModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void;
  isCreating?: boolean;
  error?: string | null;
}

export function TunnelExplanationModal({
  isOpen,
  onClose,
  onConfirm,
  isCreating = false,
  error = null,
}: TunnelExplanationModalProps) {
  const [dontShowAgain, setDontShowAgain] = useState(false);

  const handleConfirm = () => {
    if (dontShowAgain) {
      localStorage.setItem(TUNNEL_EXPLANATION_DISMISSED_KEY, "true");
    }
    onConfirm();
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-[500px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            Create tunnel
          </DialogTitle>
          <DialogDescription className="pt-4">
            Tunneling allows you to expose your local MCP servers over HTTPS for
            remote access.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 rounded-full bg-primary/10 p-2">
              <FlaskConical className="h-4 w-4 text-primary" />
            </div>
            <div className="flex-1">
              <h4 className="font-medium text-sm mb-1">Test with ChatGPT</h4>
              <p className="text-sm text-muted-foreground">
                Get an HTTPS URL to test your MCP server with ChatGPT Developer
                Mode or other remote clients.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3">
            <div className="mt-0.5 rounded-full bg-primary/10 p-2">
              <Copy className="h-4 w-4 text-primary" />
            </div>
            <div className="flex-1">
              <h4 className="font-medium text-sm mb-1">Paste the URL</h4>
              <p className="text-sm text-muted-foreground">
                Copy the tunnel URL and paste it into ChatGPT settings.
              </p>
            </div>
          </div>

          <div className="flex items-start gap-3">
            <div className="mt-0.5 rounded-full bg-primary/10 p-2">
              <KeyRound className="h-4 w-4 text-primary" />
            </div>
            <div className="flex-1">
              <h4 className="font-medium text-sm mb-1">Secured at the edge</h4>
              <p className="text-sm text-muted-foreground">
                Requests without the secret key are rejected at MCPJam's relay
                edge before they reach your machine, and the tunnel only exposes
                this one server. Use Rotate to revoke the current URL, or close
                the tunnel when you're done.
              </p>
            </div>
          </div>
        </div>

        <p className="text-sm text-amber-600 dark:text-amber-400 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          Anyone with the full URL (including its secret key) can use this
          server. Share it carefully, rotate it if it leaks, and close the
          tunnel when done.
        </p>

        {error ? (
          <Alert variant="destructive">
            <AlertDescription className="space-y-1.5">
              {error === "Sign in to create a tunnel." ? (
                <p>{error}</p>
              ) : (
                <>
                  <p>
                    Couldn&apos;t create the tunnel. MCPJam couldn&apos;t reach
                    its tunnel service. Try again, or restart MCPJam if it keeps
                    happening.
                  </p>
                  <details className="text-xs">
                    <summary className="cursor-pointer select-none">
                      Technical details
                    </summary>
                    <pre className="mt-1.5 max-h-28 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px]">
                      {scrubLogText(error)}
                    </pre>
                  </details>
                </>
              )}
            </AlertDescription>
          </Alert>
        ) : null}

        <DialogFooter className="sm:justify-between">
          <div className="flex items-center space-x-2">
            <Checkbox
              id="dont-show-again"
              checked={dontShowAgain}
              onCheckedChange={(checked) => setDontShowAgain(checked === true)}
              disabled={isCreating}
            />
            <label
              htmlFor="dont-show-again"
              className="text-sm text-muted-foreground cursor-pointer select-none"
            >
              Don't show this again
            </label>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={isCreating}>
              Cancel
            </Button>
            <Button onClick={handleConfirm} disabled={isCreating}>
              {isCreating ? "Creating..." : "Create tunnel"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
