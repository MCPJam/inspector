import type { ComponentProps } from "react";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@mcpjam/design-system/cn";

/** Filled brand actions with reading-text contrast and opaque focus rings. */
export function HandoffPrimaryButton({
  className,
  ...props
}: ComponentProps<typeof Button>) {
  return (
    <Button
      type="button"
      {...props}
      className={cn(
        "h-auto min-h-12 w-full whitespace-normal bg-primary-strong text-base font-medium text-primary-strong-foreground shadow-none hover:bg-primary-strong/95 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card",
        className,
      )}
    />
  );
}
