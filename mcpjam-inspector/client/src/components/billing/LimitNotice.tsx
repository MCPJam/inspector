import { useState } from "react";
import { AlertTriangle, Check, CircleAlert, Clock } from "lucide-react";
import { Alert } from "@mcpjam/design-system/alert";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@mcpjam/design-system/cn";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { toast } from "@/lib/toast";
import {
  resolveLimitPresentation,
  type LimitNoticeSurface,
  type LimitRefusal,
  type LimitViewerContext,
  type ResolvedLimitMove,
} from "@/shared/limit-refusal";
import { CooldownRetryButton } from "./CooldownRetryButton";
import { JamIllustration } from "./JamIllustration";

export interface LimitNoticeProps {
  refusal: LimitRefusal;
  viewer: LimitViewerContext;
  surface: Exclude<LimitNoticeSurface, "toast">;
  onAction?: (
    move: ResolvedLimitMove,
  ) => void | boolean | Promise<boolean | void>;
  onDismiss?: () => void;
  /** Keep dialog inline in Storybook so screenshots capture it without portal clipping. */
  inlineDialogPreview?: boolean;
  /** Freeze countdown timers for deterministic snapshots. */
  pauseCountdown?: boolean;
  className?: string;
}

/**
 * Raises a standard Sonner toast via `@/lib/toast` for background limit stops.
 * Left-anchored stacked layout: icon + title inline, body copy below, CTA below.
 */
export function showLimitToast(
  refusal: LimitRefusal,
  viewer: LimitViewerContext,
  onAction?: (move: ResolvedLimitMove) => void,
  options?: { duration?: number },
): string | number {
  const resolved = resolveLimitPresentation(refusal, viewer);
  const fn = resolved.tone === "error" ? toast.error : toast.warning;
  const Icon = resolved.tone === "error" ? CircleAlert : AlertTriangle;
  const iconTone =
    resolved.tone === "error" ? "text-destructive" : "text-warning";
  let toastId: string | number = "";
  toastId = fn(
    <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
      <Icon className={cn("size-4 shrink-0", iconTone)} aria-hidden />
      <span>{resolved.title}</span>
    </span>,
    {
      icon: null,
      duration: options?.duration,
      description: (
        <div className="mt-1 flex flex-col items-start gap-2.5 text-left">
          <p className="text-xs leading-relaxed text-muted-foreground">
            {resolved.whatHappened}
          </p>
          {resolved.primaryMove &&
            (resolved.primaryMove.action === "retry_after_wait" ? (
              <CooldownRetryButton
                retryAfterMs={resolved.retryAfterMs ?? 0}
                variant="default"
                className="h-7 bg-foreground px-2.5 text-xs text-background hover:bg-foreground/90"
                onRetry={() => {
                  onAction?.(resolved.primaryMove!);
                  toast.dismiss(toastId);
                }}
              />
            ) : (
              <Button
                type="button"
                size="sm"
                className="h-7 bg-foreground px-2.5 text-xs text-background hover:bg-foreground/90"
                onClick={() => {
                  onAction?.(resolved.primaryMove!);
                  toast.dismiss(toastId);
                }}
              >
                {resolved.primaryMove.label}
              </Button>
            ))}
        </div>
      ),
    },
  );
  return toastId;
}

function ActionControl({
  move,
  isPrimary,
  inAlert,
  size,
  retryAfterMs,
  pauseCountdown,
  onAction,
}: {
  move: ResolvedLimitMove;
  isPrimary: boolean;
  inAlert: boolean;
  size: "sm" | "default";
  retryAfterMs?: number;
  pauseCountdown?: boolean;
  onAction?: (
    move: ResolvedLimitMove,
  ) => void | boolean | Promise<boolean | void>;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);

  if (move.action === "retry_after_wait") {
    return (
      <CooldownRetryButton
        retryAfterMs={retryAfterMs ?? 0}
        onRetry={() => void onAction?.(move)}
        size={size}
        variant={inAlert ? "outline" : isPrimary ? "default" : "outline"}
        paused={pauseCountdown}
        className={
          inAlert && isPrimary
            ? "border-foreground/20 bg-foreground text-background hover:bg-foreground/90"
            : undefined
        }
      />
    );
  }

  const handleClick = () => {
    if (move.action === "copy_message") {
      setConfirmed(true);
      void onAction?.(move);
      return;
    }
    if (move.action === "ask_owner") {
      if (pending || confirmed) return;
      const result = onAction?.(move);
      if (result instanceof Promise) {
        setPending(true);
        void result
          .then((sent) => {
            if (sent === true) setConfirmed(true);
          })
          .finally(() => setPending(false));
      } else if (result === true) {
        setConfirmed(true);
      }
      return;
    }
    void onAction?.(move);
  };

  const label = confirmed
    ? move.action === "copy_message"
      ? "Copied"
      : "Request sent"
    : move.label;

  const alertPrimary = inAlert && isPrimary;
  return (
    <Button
      type="button"
      size={size}
      variant={alertPrimary ? "secondary" : isPrimary ? "default" : "outline"}
      disabled={pending}
      className={
        alertPrimary
          ? "bg-foreground text-background hover:bg-foreground/90"
          : undefined
      }
      onClick={handleClick}
    >
      {confirmed ? (
        <Check className="mr-1.5 size-3.5" aria-hidden="true" />
      ) : null}
      {label}
    </Button>
  );
}

export function LimitNotice({
  refusal,
  viewer,
  surface,
  onAction,
  onDismiss,
  inlineDialogPreview = false,
  pauseCountdown = false,
  className,
}: LimitNoticeProps) {
  const resolved = resolveLimitPresentation(refusal, viewer);

  if (surface === "dialog" && resolved.suppressDialog) {
    return null;
  }

  if (surface === "dialog") {
    const actions = (
      <div
        className={cn(
          "grid grid-cols-1 gap-2 pt-1",
          resolved.primaryMove && resolved.secondaryMove
            ? "sm:grid-cols-2"
            : "",
        )}
      >
        {resolved.secondaryMove ? (
          <ActionControl
            move={resolved.secondaryMove}
            isPrimary={false}
            inAlert={false}
            size="default"
            retryAfterMs={resolved.retryAfterMs}
            pauseCountdown={pauseCountdown}
            onAction={onAction}
          />
        ) : null}
        {resolved.primaryMove ? (
          <ActionControl
            move={resolved.primaryMove}
            isPrimary
            inAlert={false}
            size="default"
            retryAfterMs={resolved.retryAfterMs}
            pauseCountdown={pauseCountdown}
            onAction={onAction}
          />
        ) : null}
      </div>
    );

    const tertiary = resolved.tertiaryLink ? (
      <div className="pt-1 text-center">
        <Button
          type="button"
          variant="link"
          size="sm"
          onClick={() => onAction?.(resolved.tertiaryLink!)}
          className="h-auto p-0 text-xs font-medium"
        >
          {resolved.tertiaryLink.label}
        </Button>
      </div>
    ) : null;

    const illustration =
      refusal.category === "credits" || refusal.category === "plan_limit" ? (
        <JamIllustration />
      ) : null;

    if (inlineDialogPreview) {
      return (
        <div
          data-testid="limit-notice-dialog"
          className={cn(
            "w-full max-w-md rounded-xl border border-border bg-background p-6 shadow-sm",
            className,
          )}
        >
          <div className="grid gap-4">
            {illustration}
            <div className="flex flex-col gap-2 text-center sm:text-left">
              <h3 className="text-lg font-semibold leading-none text-foreground">
                {resolved.title}
              </h3>
              <p className="text-sm text-muted-foreground text-pretty">
                {resolved.whatHappened}
              </p>
            </div>
            {actions}
            {tertiary}
          </div>
        </div>
      );
    }

    return (
      <Dialog
        open
        onOpenChange={(next) => {
          if (!next) onDismiss?.();
        }}
      >
        <DialogContent className="sm:max-w-md">
          {illustration}
          <DialogHeader>
            <DialogTitle>{resolved.title}</DialogTitle>
            <DialogDescription className="text-pretty">
              {resolved.whatHappened}
            </DialogDescription>
          </DialogHeader>
          {actions}
          {tertiary}
        </DialogContent>
      </Dialog>
    );
  }

  const Icon =
    resolved.tone === "error"
      ? CircleAlert
      : refusal.category === "platform_capacity" ||
          refusal.category === "rate_limit"
        ? Clock
        : AlertTriangle;

  const stackActionsBelow =
    Boolean(resolved.primaryMove || resolved.secondaryMove) &&
    resolved.whatHappened.length > 90;

  return (
    <Alert
      data-testid={`limit-notice-${surface}`}
      layout="detailed"
      tone={resolved.tone}
      role="group"
      className={cn(
        "text-sm text-foreground",
        surface === "banner" ? "rounded-none border-x-0 px-5 py-4" : "p-4",
        className,
      )}
    >
      <Icon data-slot="alert-icon" aria-hidden="true" />
      <div className="col-start-2 flex min-w-0 flex-col gap-3">
        <div
          className={cn(
            "flex min-w-0 gap-x-4 gap-y-3.5",
            stackActionsBelow
              ? "flex-col items-start"
              : "flex-wrap items-center justify-between",
          )}
        >
          <div
            className={cn(
              "min-w-0 space-y-1.5 wrap-anywhere",
              stackActionsBelow ? "w-full" : "flex-1 basis-56",
            )}
          >
            <p className="font-medium leading-5 text-foreground">
              {resolved.title}
            </p>
            {resolved.whatHappened ? (
              <p className="leading-relaxed text-muted-foreground text-pretty">
                {resolved.whatHappened}
              </p>
            ) : null}
          </div>
          {resolved.primaryMove || resolved.secondaryMove ? (
            <div className="flex shrink-0 flex-wrap items-center gap-2.5">
              {resolved.secondaryMove ? (
                <ActionControl
                  move={resolved.secondaryMove}
                  isPrimary={false}
                  inAlert
                  size="sm"
                  retryAfterMs={resolved.retryAfterMs}
                  pauseCountdown={pauseCountdown}
                  onAction={onAction}
                />
              ) : null}
              {resolved.primaryMove ? (
                <ActionControl
                  move={resolved.primaryMove}
                  isPrimary
                  inAlert
                  size="sm"
                  retryAfterMs={resolved.retryAfterMs}
                  pauseCountdown={pauseCountdown}
                  onAction={onAction}
                />
              ) : null}
            </div>
          ) : null}
        </div>
        {resolved.tertiaryLink ? (
          <div>
            <Button
              type="button"
              variant="link"
              size="sm"
              onClick={() => onAction?.(resolved.tertiaryLink!)}
              className="h-auto p-0 text-xs font-medium"
            >
              {resolved.tertiaryLink.label}
            </Button>
          </div>
        ) : null}
      </div>
    </Alert>
  );
}
