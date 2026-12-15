import { Button } from "@mcpjam/design-system/button";
import type { ConnectionStatus } from "@/state/app-types";

/**
 * The Import test cases dialog's sign-in states: an extract that failed
 * because a server's sign-in is gone, and the dialog reopened after the user
 * left to sign in again. Reconnecting is a full-page redirect, so the copy
 * says what the user will have to redo.
 */
export function ImportDialogSignIn({
  serverName,
  status,
  returnedFileName,
  reconnecting,
  onReconnect,
}: {
  serverName: string;
  /** The server's connection status now, when known. */
  status?: ConnectionStatus;
  /** Set when the dialog reopened after a reconnect; the file to choose again. */
  returnedFileName?: string;
  reconnecting: boolean;
  onReconnect?: () => void;
}) {
  if (returnedFileName !== undefined && status === "connected") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {`Signed in to "${serverName}". `}
        {returnedFileName
          ? `Choose "${returnedFileName}" again to extract cases.`
          : "Choose the file again to extract cases."}
      </p>
    );
  }
  if (
    returnedFileName !== undefined &&
    (status === "connecting" || status === "oauth-flow")
  ) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {`Finishing sign-in to "${serverName}"…`}
      </p>
    );
  }
  if (reconnecting) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {`Opening sign-in for "${serverName}"…`}
      </p>
    );
  }
  if (!onReconnect) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm text-muted-foreground">
        {returnedFileName !== undefined
          ? `"${serverName}" is still not connected. Reconnect to sign in again.`
          : `Reconnecting leaves this page to sign in to "${serverName}". When you return, choose the file again.`}
      </p>
      <Button variant="outline" onClick={onReconnect}>
        {`Reconnect "${serverName}"`}
      </Button>
    </div>
  );
}
