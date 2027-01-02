import { TriangleAlert } from "lucide-react";
import { Checkbox } from "@mcpjam/design-system/checkbox";
import { PreflightNotice } from "./preflight-notice";

const toolList = new Intl.ListFormat("en");

/** On a cancelled run: the writes whose result never came back. */
export function UncertainWritesLine({ tools }: { tools: readonly string[] }) {
  if (!tools.length) return null;
  return (
    <p
      className="flex items-center gap-1.5 text-[12.5px] text-warning-foreground"
      data-testid="evaluate-run-uncertain-writes"
    >
      <TriangleAlert className="size-3.5 shrink-0 text-warning" aria-hidden />
      Cancelled while {toolList.format(tools)} was running. Its result is
      unknown, so check your server before you run again.
    </p>
  );
}

/** In Set up run: Start waits until the person has checked those writes. */
export function UncertainWritesCheck({
  tools,
  checked,
  disabled,
  onCheckedChange,
}: {
  tools: readonly string[];
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <PreflightNotice>
      <p className="font-medium text-foreground">
        Running again can repeat {toolList.format(tools)}.
      </p>
      <p className="text-muted-foreground">
        The cancelled run stopped before its result came back.
      </p>
      <label className="flex items-center gap-2 pt-1 text-foreground">
        <Checkbox
          checked={checked}
          disabled={disabled}
          onCheckedChange={(value) => onCheckedChange(value === true)}
        />
        I checked my server. Run it again.
      </label>
    </PreflightNotice>
  );
}
