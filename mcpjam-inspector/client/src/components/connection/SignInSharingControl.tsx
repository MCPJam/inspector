import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@mcpjam/design-system/alert-dialog";
import { describeConvexFailure } from "@/lib/convex-error";
import type {
  SharingOperation,
  UpdateSharing,
} from "@/hooks/use-sign-in-sharing";
import type { OAuthConnection } from "@/shared/oauth-connections";

const tokenNotice = "Tokens already sent can still work until they expire.";
const actions = {
  share: {
    label: "Share with project",
    title: (name: string) => `Share ${name} with this project?`,
    body: "All project members can use this account in hosted runs and save it in evals. Local runs stay off until you allow them.",
    error: "Couldn't share this account. Try again.",
  },
  unshare: {
    label: "Stop sharing",
    title: (name: string) => `Stop sharing ${name}?`,
    body: `You keep your account. Members lose access and evals that use it will need another account. ${tokenNotice}`,
    error: "Couldn't stop sharing this account. Try again.",
  },
  allowLocal: {
    label: "Allow local runs",
    title: (name: string) => `Allow local runs for ${name}?`,
    body: "Members’ local apps can receive this account’s access token unless your organization blocks it. The token can work until it expires, even if you stop sharing.",
    error: "Couldn't allow local runs for this account. Try again.",
  },
  denyLocal: {
    label: "Stop local runs",
    title: (name: string) => `Stop local runs for ${name}?`,
    body: `Members can still use this account in hosted runs. ${tokenNotice}`,
    error: "Couldn't stop local runs for this account. Try again.",
  },
};

export function sharingOperations(row: OAuthConnection): SharingOperation[] {
  const local = row.localDeliveryAllowed ? "denyLocal" : "allowLocal";
  switch (row.access) {
    case "personal":
      return row.canShare && !row.needsReauth ? ["share"] : [];
    case "sharedByYou":
      return row.needsReauth && !row.localDeliveryAllowed
        ? ["unshare"]
        : ["unshare", local];
    case "project":
      return row.needsReauth && !row.localDeliveryAllowed ? [] : [local];
    default:
      return [];
  }
}

export function sharingActionLabel(operation: SharingOperation) {
  return actions[operation].label;
}

export function SignInSharingControl({
  connectionId,
  name,
  operation,
  onChange,
  onClose,
}: {
  connectionId: string;
  name: string;
  operation: SharingOperation;
  onChange: UpdateSharing;
  onClose: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const action = actions[operation];
  const apply = async () => {
    setSaving(true);
    setError(undefined);
    try {
      await onChange(connectionId, operation);
      onClose();
    } catch (failure) {
      const refusal = describeConvexFailure(failure, action.error);
      setError(refusal.refusal ? refusal.message : action.error);
      setSaving(false);
    }
  };

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">
            {action.title(name)}
          </AlertDialogTitle>
          <AlertDialogDescription>{action.body}</AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={saving}
            onClick={(event) => {
              event.preventDefault();
              void apply();
            }}
          >
            {saving ? "Saving…" : action.label}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
