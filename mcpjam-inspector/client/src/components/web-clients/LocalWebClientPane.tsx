import { useCallback, useSyncExternalStore } from "react";
import { Copy, Globe, Loader2, TriangleAlert, UserRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@mcpjam/design-system/cn";
import { Progress } from "@mcpjam/design-system/progress";
import { webClientName, webClientSite } from "@/lib/web-accounts/clients";
import {
  LOCAL_BROWSER_INSTALL_COMMAND,
  showLocalWebClientSignIn,
  type LocalWebClientStatus,
} from "@/lib/web-accounts/local-sign-in";
import {
  installLocalWebClientBrowser,
  useLocalWebClientStore,
  watchLocalWebClient,
} from "@/stores/local-web-client-store";
import type { WebClientVendor } from "@/shared/web-clients";
import type { WebClientPaneParts } from "./WebClientPane";

/*
 * The browser pane for Claude web and ChatGPT web on a local Inspector. The
 * profile on this computer is the account and turns open their own window,
 * so the pane says where the sign-in stands instead of showing a browser.
 */

export type LocalPaneState =
  | "checking"
  | "signing_in"
  | "signed_out"
  | "signed_in"
  | "in_use"
  | "browser_installing"
  | "browser_missing"
  | "relay_unreachable"
  | "relay_replaced"
  | "check_failed";

export function localPaneState(
  status: LocalWebClientStatus | undefined,
  signingIn: boolean,
  error: string | undefined,
): LocalPaneState {
  if (signingIn) return "signing_in";
  if (error) return "check_failed";
  if (!status) return "checking";
  if (status.browser.state === "installing") return "browser_installing";
  if (status.browser.state !== "ready" || status.signIn === "browser_missing")
    return "browser_missing";
  if (status.relay === "replaced") return "relay_replaced";
  if (status.signIn === "signed_in")
    return status.relay === "unreachable" ? "relay_unreachable" : "signed_in";
  return status.signIn;
}

type PaneCopy = {
  chip: string;
  icon: "spin" | "user" | "alert";
  tone: "muted" | "destructive" | "warning" | "foreground";
  detail?: string;
  note: string;
  /** The one action that unblocks the state. */
  action?: "sign_in" | "show" | "check";
};

function paneCopy(
  vendor: WebClientVendor,
  state: LocalPaneState,
  status: LocalWebClientStatus | undefined,
  error: string | undefined,
): PaneCopy {
  const site = webClientSite(vendor);
  const client = webClientName(vendor);
  const idle = `${client} opens in its own window on this computer when you send a message.`;
  const percent = status?.browser.percent;
  switch (state) {
    case "checking":
      return {
        chip: "Checking sign-in…",
        icon: "spin",
        tone: "muted",
        note: idle,
      };
    case "signing_in":
      return {
        chip: "Signing in…",
        icon: "spin",
        tone: "foreground",
        note: `Sign in to ${site} in the window that opened on your desktop, then close it.`,
        action: "show",
      };
    case "signed_out":
      return {
        chip: "Not signed in",
        icon: "user",
        tone: "muted",
        note: `Send a message to open a window and sign in to ${site}.`,
        action: "sign_in",
      };
    case "signed_in":
      return {
        chip: "Signed in",
        icon: "user",
        tone: "foreground",
        detail: "This computer",
        note: idle,
      };
    case "in_use":
      return {
        chip: "In use by another chat",
        icon: "alert",
        tone: "warning",
        note: `${client} is open in another chat on this computer. It's free again when that chat finishes.`,
        action: "check",
      };
    case "browser_installing":
      return {
        chip: `Installing browser${percent === undefined ? "" : ` ${percent}%`}`,
        icon: "spin",
        tone: "muted",
        note: `${site} works once the browser finishes installing.`,
      };
    case "browser_missing":
      return {
        chip: "Browser not installed",
        icon: "alert",
        tone: "destructive",
        note: `${site} works once Chromium is installed. Install it above.`,
      };
    case "relay_unreachable":
      return {
        chip: `${site} can't reach this Inspector`,
        icon: "alert",
        tone: "destructive",
        note: `${site} can't reach this Inspector. Check your internet connection.`,
        action: "check",
      };
    case "relay_replaced":
      return {
        chip: "In use by another Inspector",
        icon: "alert",
        tone: "warning",
        note: `Another MCPJam Inspector on this computer is using ${client}. Close it, then restart this one.`,
      };
    case "check_failed":
      return {
        chip: "Couldn't check sign-in. Check again.",
        icon: "alert",
        tone: "destructive",
        note: error ?? `Couldn't check your ${site} sign-in. Check again.`,
        action: "check",
      };
  }
}

const ICONS = { spin: Loader2, user: UserRound, alert: TriangleAlert };
const TONES = {
  muted: "text-muted-foreground",
  destructive: "text-destructive",
  warning: "text-warning",
  foreground: "text-foreground",
};

const reportFailure = (fallback: string) => (error: unknown) =>
  toast.error(
    error instanceof Error && error.message ? error.message : fallback,
  );

/**
 * Installs Chromium from the pane. A failed install says why and offers to
 * try again. Outside the desktop app the command stays as a fallback, whole:
 * it wraps rather than being cut off.
 */
function BrowserInstallBanner({
  vendor,
  error,
}: {
  vendor: WebClientVendor;
  /** The installer's reason, after a failed install. */
  error?: string;
}) {
  const failed = error !== undefined;
  const install = () =>
    installLocalWebClientBrowser(vendor).catch(
      reportFailure("Couldn't start the Chromium install. Try again."),
    );
  return (
    <div
      role="alert"
      className="flex shrink-0 flex-col gap-1.5 border-b border-border bg-destructive/10 px-3 py-1.5 text-xs text-foreground"
    >
      <div className="flex items-start gap-2">
        <span className="min-w-0 flex-1 py-0.5" data-testid="browser-install-message">
          {failed
            ? `Chromium didn't install.${error ? ` ${error}` : ""}`
            : `${webClientName(vendor)} needs Chromium to open ${webClientSite(vendor)}. It's about 150 MB.`}
        </span>
        <Button
          type="button"
          size="sm"
          className="h-6 shrink-0 px-2 text-xs"
          onClick={install}
        >
          {failed ? "Try again" : "Install Chromium"}
        </Button>
      </div>
      {window.isElectron ? null : <BrowserInstallCommand />}
    </div>
  );
}

function BrowserInstallCommand() {
  return (
    <div className="flex items-start gap-2 text-muted-foreground">
      <span className="shrink-0 py-0.5">Or run</span>
      <code
        className="min-w-0 flex-1 whitespace-pre-wrap break-words py-0.5 font-mono"
        data-testid="browser-install-command"
      >
        {LOCAL_BROWSER_INSTALL_COMMAND}
      </code>
      <button
        type="button"
        className="shrink-0 rounded-md p-1 text-muted-foreground hover:bg-accent/60 hover:text-foreground"
        aria-label="Copy command"
        title="Copy command"
        onClick={() => {
          navigator.clipboard
            .writeText(LOCAL_BROWSER_INSTALL_COMMAND)
            .then(() => toast.success("Command copied."))
            .catch(
              reportFailure(
                "Couldn't copy the command. Select it and copy it instead.",
              ),
            );
        }}
      >
        <Copy className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}

/** The pane's parts for a web client on this computer; `null` elsewhere. */
export function useLocalWebClientPaneParts(
  vendor: WebClientVendor | undefined,
): WebClientPaneParts | null {
  // Watching reads the status now, and again while it settles.
  const subscribe = useCallback(
    (onChange: () => void) => {
      const stop = vendor ? watchLocalWebClient(vendor) : undefined;
      const unsubscribe = useLocalWebClientStore.subscribe(onChange);
      return () => {
        unsubscribe();
        stop?.();
      };
    },
    [vendor],
  );
  const store = useSyncExternalStore(
    subscribe,
    useLocalWebClientStore.getState,
  );
  if (!vendor) return null;

  const status = store.statuses[vendor];
  const error = store.errors[vendor];
  const state = localPaneState(status, !!store.signingIn[vendor], error);
  const copy = paneCopy(vendor, state, status, error);
  const Icon = ICONS[copy.icon];
  const site = webClientSite(vendor);
  const check = () =>
    store.refresh(vendor).catch((failure: unknown) => {
      // The store keeps the error; the pane shows it.
      console.debug("[web-clients] the local status read failed", failure);
    });
  const show = () =>
    showLocalWebClientSignIn(vendor).catch(
      reportFailure(`Couldn't show the ${site} window. Try again.`),
    );
  const signIn = () =>
    store
      .signIn(vendor)
      .catch(
        reportFailure(`Couldn't open the ${site} sign-in window. Try again.`),
      );
  const chipAction =
    copy.action === "sign_in" ? (
      <Button
        type="button"
        size="sm"
        className="h-6 shrink-0 px-2 text-xs"
        onClick={signIn}
      >
        Sign in
      </Button>
    ) : copy.action === "show" ? (
      <Button
        type="button"
        size="sm"
        variant="ghost"
        className="h-6 shrink-0 px-2 text-xs"
        onClick={show}
      >
        Show window
      </Button>
    ) : null;

  return {
    chip: (
      <div
        className="mr-auto flex min-w-0 items-center gap-1"
        data-testid="local-web-status-chip"
      >
        <span className="shrink-0 px-1 text-xs font-medium text-foreground">
          {webClientName(vendor)}
        </span>
        <span
          className={cn(
            "flex min-w-0 items-center gap-1.5 px-1 text-xs",
            TONES[copy.tone],
          )}
        >
          <Icon
            className={cn(
              "size-3.5 shrink-0",
              copy.icon === "spin" && "animate-spin",
            )}
            aria-hidden
          />
          <span className="truncate">{copy.chip}</span>
          {copy.detail ? (
            <span className="shrink-0 text-muted-foreground">
              {copy.detail}
            </span>
          ) : null}
        </span>
        {chipAction}
      </div>
    ),
    banner:
      state === "browser_installing" ? (
        <Progress
          value={status?.browser.percent ?? 0}
          className="h-1 shrink-0 rounded-none"
        />
      ) : state === "browser_missing" ? (
        <BrowserInstallBanner
          vendor={vendor}
          error={
            status?.browser.state === "failed"
              ? (status.browser.error ?? "")
              : undefined
          }
        />
      ) : null,
    blocker: (
      <div
        role="status"
        data-testid="local-web-pane-note"
        className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center"
      >
        <Globe className="size-5 shrink-0 text-muted-foreground" aria-hidden />
        <p className="max-w-xs text-xs text-muted-foreground">{copy.note}</p>
        {copy.action === "show" || copy.action === "check" ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={copy.action === "show" ? show : check}
          >
            {copy.action === "show" ? "Show sign-in window" : "Check again"}
          </Button>
        ) : null}
      </div>
    ),
  };
}
