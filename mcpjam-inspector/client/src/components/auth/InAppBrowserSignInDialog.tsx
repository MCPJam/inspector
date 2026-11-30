import { useState } from "react";
import { Check, Copy, ExternalLink, Globe, MoreHorizontal } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { Button } from "@mcpjam/design-system/button";
import { androidBrowserIntentUrl } from "@/shared/in-app-browser";
import { copyToClipboard } from "@/lib/clipboard";
import { useInAppBrowserSignInStore } from "@/stores/in-app-browser-sign-in-store";

function MenuChip({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex h-7 items-center gap-1.5 rounded-md border bg-background px-2 text-xs font-medium text-foreground">
      {children}
    </span>
  );
}

export function InAppBrowserSignInDialog() {
  const open = useInAppBrowserSignInStore((state) => state.open);
  const appName = useInAppBrowserSignInStore((state) => state.appName);
  const answer = useInAppBrowserSignInStore((state) => state.answer);
  const [copied, setCopied] = useState(false);
  const url = globalThis.location.href;
  const intentUrl = androidBrowserIntentUrl(url, navigator.userAgent);
  const browserName = appName === "this app" ? "this app’s" : `${appName}’s`;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          answer(false);
          setCopied(false);
        }
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] gap-5 overflow-y-auto sm:max-w-sm">
        <DialogHeader className="items-start gap-3 text-left">
          <span className="flex size-10 items-center justify-center rounded-lg border bg-muted text-foreground">
            <Globe className="size-5" aria-hidden="true" />
          </span>
          <DialogTitle>Open in your browser to sign in</DialogTitle>
          <DialogDescription>
            Google sign-in doesn’t work in {browserName} browser.
          </DialogDescription>
        </DialogHeader>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-lg border bg-muted px-3 py-2.5 text-sm text-muted-foreground">
          Tap
          <MenuChip>
            <MoreHorizontal className="size-4" aria-hidden="true" />
            <span className="sr-only">the more button</span>
          </MenuChip>
          then
          <MenuChip>
            <ExternalLink className="size-3.5" aria-hidden="true" />
            Open in browser
          </MenuChip>
        </p>
        <div className="flex flex-col gap-2">
          {intentUrl ? (
            <Button asChild size="lg">
              <a href={intentUrl}>
                <ExternalLink aria-hidden="true" />
                Open in browser
              </a>
            </Button>
          ) : (
            <Button
              size="lg"
              onClick={async () => {
                setCopied(await copyToClipboard(url));
              }}
            >
              {copied ? (
                <Check aria-hidden="true" />
              ) : (
                <Copy aria-hidden="true" />
              )}
              {copied ? "Link copied" : "Copy link"}
            </Button>
          )}
          <Button variant="ghost" size="lg" onClick={() => answer(true)}>
            Continue here
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
