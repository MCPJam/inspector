import type { ComponentProps } from "react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@mcpjam/design-system/cn";

/** Quiet branded actions with opaque focus rings on the card surface. */
export function HandoffPrimaryButton({
  className,
  ...props
}: ComponentProps<typeof Button>) {
  return (
    <Button
      type="button"
      {...props}
      className={cn(
        "h-auto min-h-12 w-full whitespace-normal bg-primary/15 text-base font-medium text-foreground shadow-none hover:bg-primary/25 hover:text-foreground focus-visible:ring-ring",
        className,
      )}
    />
  );
}
