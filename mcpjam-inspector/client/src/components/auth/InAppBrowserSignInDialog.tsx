import { useState } from "react";
import { MoreHorizontal } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { Button } from "@mcpjam/design-system/button";
import { androidBrowserIntentUrl } from "@/shared/in-app-browser";
import { copyToClipboard } from "@/lib/clipboard";
import { useInAppBrowserSignInStore } from "@/stores/in-app-browser-sign-in-store";

export function InAppBrowserSignInDialog() {
  const appName = useInAppBrowserSignInStore((state) => state.appName);
  const answer = useInAppBrowserSignInStore((state) => state.answer);
  const [copied, setCopied] = useState(false);
  const url = globalThis.location.href;
  const intentUrl = androidBrowserIntentUrl(url, navigator.userAgent);

  return (
    <Dialog
      open={appName !== null}
      onOpenChange={(next) => {
        if (!next) {
          answer(false);
          setCopied(false);
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Open in your browser to sign in</DialogTitle>
          <DialogDescription>
            Google sign-in doesn’t work in{" "}
            {appName === "this app" ? "this app’s" : `${appName}’s`} browser.
            Tap{" "}
            <span
              role="img"
              aria-label="the more button"
              className="inline-flex size-5 translate-y-1 items-center justify-center rounded-md border bg-muted text-foreground"
            >
              <MoreHorizontal className="size-3.5" aria-hidden="true" />
            </span>{" "}
            and choose Open in browser, or copy the link.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => answer(true)}>
            Continue here
          </Button>
          {intentUrl ? (
            <Button asChild>
              <a href={intentUrl}>Open in browser</a>
            </Button>
          ) : (
            <Button
              onClick={async () => {
                setCopied(await copyToClipboard(url));
              }}
            >
              {copied ? "Link copied" : "Copy link"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
