import { Button } from "@mcpjam/design-system/button";
import {
  useMCPJamLimitDialogStore,
  type MCPJamLimitSurface,
} from "@/stores/mcpjam-limit-dialog-store";

export function CreditRecoveryButton({
  organizationId,
  surface,
}: {
  organizationId?: string;
  surface?: MCPJamLimitSurface;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      onClick={() =>
        useMCPJamLimitDialogStore.getState().notifyLimitHit({
          organizationId,
          surface,
          limitKind: "credits",
          userInitiated: true,
        })
      }
    >
      See credit options
    </Button>
  );
}
