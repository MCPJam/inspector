import {
  CopyValueButton as Button,
  type CopyValueButtonProps,
} from "@/components/ui/copy-value-button";
import { toast } from "@/lib/toast";

export function CopyValueButton(
  props: Omit<CopyValueButtonProps, "onCopyResult">,
) {
  return (
    <Button
      {...props}
      onCopyResult={(success) => {
        if (success) return;
        toast.error(
          `Could not copy the ${props.subject}. Show it and copy it by hand.`,
        );
      }}
    />
  );
}
