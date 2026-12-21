import { Button } from "@mcpjam/design-system/button";

/**
 * A connection's Trigger event, which sends the agent test data. A real client
 * has no test trigger (decision R1.5), so an Event card draws this only from
 * the Playground's devtools handle.
 */
export function EventTriggerButton({
  disabled,
  onClick,
}: {
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <Button size="sm" variant="outline" disabled={disabled} onClick={onClick}>
      Trigger event
    </Button>
  );
}
