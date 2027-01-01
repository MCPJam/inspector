import { useMemo } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { FullPayloadPane } from "@/components/shared/full-payload-pane";

export function JsonPayloadDialog({
  title,
  description,
  notice,
  payload,
  trigger,
  onClose,
}: {
  title: string;
  description?: string;
  notice?: string;
  payload: unknown;
  trigger: HTMLButtonElement;
  onClose: () => void;
}) {
  const source = useMemo(() => {
    try {
      return JSON.stringify(payload, null, 2);
    } catch {
      return "";
    }
  }, [payload]);
  const origin = useMemo(() => trigger.getBoundingClientRect(), [trigger]);

  const fallback = (
    <p role="alert">
      Couldn’t display this data as JSON. Press Esc to return to the original view.
    </p>
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        data-ph-no-capture
        onClick={(event) => event.stopPropagation()}
        className="ph-no-capture flex h-[80dvh] w-[80vw] max-w-none flex-col gap-3 overflow-hidden p-4 data-[state=open]:zoom-in-50 motion-reduce:animate-none"
        style={{
          transformOrigin: `calc(${origin.left}px - 10vw) calc(${origin.top}px - 10dvh)`,
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.focus({ preventScroll: true });
        }}
      >
        <div className="min-w-0 pr-8">
          <DialogTitle className="truncate font-mono text-sm">
            {title}
          </DialogTitle>
          <DialogDescription
            className={description ? "truncate text-xs" : "sr-only"}
          >
            {description ?? "Search, expand, or copy JSON."}
          </DialogDescription>
        </div>
        {notice && <p className="text-xs text-muted-foreground">{notice}</p>}
        <ErrorBoundary fallback={fallback}>
          {source ? (
            <FullPayloadPane source={source} value={payload} hasPayload />
          ) : fallback}
        </ErrorBoundary>
      </DialogContent>
    </Dialog>
  );
}
