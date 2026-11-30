import { useState } from "react";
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
import { reportCaught } from "@/lib/error-reporting";
import { useInAppBrowserSignInStore } from "@/stores/in-app-browser-sign-in-store";

export function InAppBrowserSignInDialog() {
  const appName = useInAppBrowserSignInStore((state) => state.appName);
  const dismiss = useInAppBrowserSignInStore((state) => state.dismiss);
  const [copied, setCopied] = useState(false);
  const url = globalThis.location.href;
  const intentUrl = androidBrowserIntentUrl(url, navigator.userAgent);

  const continueHere = () => {
    const { continueHere: start } = useInAppBrowserSignInStore.getState();
    dismiss();
    void Promise.resolve(start?.()).catch((error) => {
      reportCaught(error, { source: "in_app_browser_continue_sign_in" });
    });
  };

  return (
    <Dialog
      open={appName !== null}
      onOpenChange={(next) => {
        if (!next) {
          dismiss();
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
            Tap ⋯ and choose Open in browser, or copy the link.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={continueHere}>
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
