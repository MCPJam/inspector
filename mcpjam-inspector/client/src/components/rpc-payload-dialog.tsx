import { useMemo } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@mcpjam/design-system/dialog";
import {
  describeTruncatedRpcPayload,
  isTruncatedRpcPayload,
} from "@/shared/rpc-log-truncation";
import { FullPayloadPane } from "./shared/full-payload-pane";

export function RpcPayloadDialog({
  title,
  request,
  server,
  timestamp,
  payload,
  trigger,
  onClose,
}: {
  title: string;
  request: boolean;
  server: string;
  timestamp: string;
  payload: object;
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

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="flex h-[80dvh] w-[80vw] max-w-none flex-col gap-3 overflow-hidden p-4 data-[state=open]:zoom-in-50 motion-reduce:animate-none"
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
            {request ? "Request" : "Response"} · {title}
          </DialogTitle>
          <DialogDescription className="truncate text-xs">
            {server} · {new Date(timestamp).toLocaleTimeString()}
          </DialogDescription>
        </div>
        {isTruncatedRpcPayload(payload) && (
          <p className="text-xs text-muted-foreground">
            {describeTruncatedRpcPayload(payload)}
          </p>
        )}
        {source ? (
          <FullPayloadPane tree source={source} value={payload} hasPayload />
        ) : (
          <p role="alert">This payload could not be formatted as JSON.</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
