import { Button } from "@mcpjam/design-system/button";
import { cn } from "@mcpjam/design-system/cn";
import { Download, Loader2 } from "lucide-react";
import { useUpdateNotification } from "@/hooks/useUpdateNotification";
import type { UpdateStatus } from "@/types/electron";

function updateLabel(status: UpdateStatus, restartRequested: boolean) {
  if (status.kind === "recovering") return "Restarting to retry update…";
  if (restartRequested) return "Updating…";
  if (status.kind === "pending") return "Downloading…";
  if (status.kind === "retry-waiting") return "Retrying download…";
  if (status.kind === "failed") {
    if (status.action === "retry-download") return "Retry download";
    if (status.action === "relaunch-retry") return "Relaunch to retry";
    return "Show recovery steps";
  }
  return "Relaunch to update";
}

export function DesktopUpdateButton({
  layout,
}: {
  layout: "sidebar" | "collapsed" | "error";
}) {
  const {
    status,
    restartRequested,
    showUpdateError,
    retryUpdate,
    restartAndInstall,
  } = useUpdateNotification();
  if (!window.isElectron) return null;

  const collapsed = layout === "collapsed";
  const busy =
    restartRequested ||
    status.kind === "recovering" ||
    status.kind === "pending" ||
    status.kind === "retry-waiting";
  const label = updateLabel(status, restartRequested);
  const handleClick = () => {
    if (busy) return;
    if (status.kind === "failed") {
      if (status.action === "instructions") showUpdateError();
      else retryUpdate();
    } else restartAndInstall();
  };

  const button = status.kind !== "idle" && (
    <Button
      size={collapsed ? "icon" : layout === "sidebar" ? "sm" : "default"}
      variant={layout === "error" ? "contrast" : "default"}
      aria-label={label}
      title={collapsed ? label : undefined}
      onClick={handleClick}
      disabled={busy}
      className={cn(
        layout !== "error" && "gap-1 rounded-full text-[11px]",
        collapsed && "size-8 p-0",
        layout === "sidebar" && "h-5 w-full px-2",
      )}
    >
      {busy ? (
        <Loader2
          className={cn(
            "animate-spin motion-reduce:animate-none",
            layout === "sidebar" ? "size-2.5" : "size-4",
          )}
          aria-hidden
        />
      ) : collapsed ? (
        <Download className="size-4" aria-hidden />
      ) : null}
      {!collapsed && label}
    </Button>
  );
  return (
    <>
      <span role="status" aria-live="polite" className="sr-only">
        {status.kind === "downloaded" && !restartRequested
          ? "Update ready. Relaunch to update."
          : null}
      </span>
      {layout === "error"
        ? button
        : button && (
            <div
              className={cn("pt-2", collapsed ? "flex justify-center" : "px-3")}
            >
              {button}
            </div>
          )}
    </>
  );
}
