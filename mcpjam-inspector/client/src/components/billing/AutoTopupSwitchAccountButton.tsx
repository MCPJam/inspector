import { Button } from "@mcpjam/design-system/button";
import { useSignOut } from "@/hooks/use-sign-out";

export function AutoTopupSwitchAccountButton() {
  const switchAccount = useSignOut({ returnToCurrentPage: true });

  return (
    <Button variant="outline" onClick={switchAccount}>
      Switch account
    </Button>
  );
}
