/**
 * The OAuth check `oauth_insufficient_scope_403` reads two inputs from its
 * row: a tool that needs a scope, and that scope. The check leaves the scope
 * out of the token, then calls the tool. No metadata says which tool needs
 * which scope, so the operator names both.
 */
import { useId } from "react";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import type { InsufficientScopeProbe } from "@/hooks/use-conformance-probes";
import { FIELD_BOX } from "./ArgumentFields";
import {
  ConformanceProbeField,
  type ProbeCopy,
  type ProbeTools,
} from "./ConformanceProbeField";

/** The OAuth check whose row shows this field. */
export const INSUFFICIENT_SCOPE_CHECK = "oauth_insufficient_scope_403";

const TOOL_COPY: ProbeCopy = {
  label: "Tool that needs the scope",
  hint: "Called once. Pick a tool that needs the scope below.",
  unsetHint: "Pick a tool and a scope to leave out to run this check.",
};

/** Without both a tool and a scope, the check is skipped. */
export function InsufficientScopeField({
  tools,
  probe,
  checkTitle,
  onChange,
  onValidChange,
}: {
  tools: ProbeTools;
  probe: InsufficientScopeProbe | undefined;
  checkTitle?: string;
  onChange: (probe: InsufficientScopeProbe | undefined) => void;
  /** False while the tool's Raw JSON arguments hold text that does not parse. */
  onValidChange?: (valid: boolean) => void;
}) {
  const scopeId = useId();
  const scope = probe?.scope ?? "";
  // A picked tool or a typed scope alone is kept, so neither is lost while
  // the other is still empty.
  const change = (next: InsufficientScopeProbe) =>
    onChange(next.toolName || next.scope ? next : undefined);
  return (
    <div className="space-y-2">
      <ConformanceProbeField
        copy={TOOL_COPY}
        tools={tools}
        probe={probe?.toolName ? probe : undefined}
        onChange={(next) =>
          change({
            toolName: next?.toolName ?? "",
            ...(next?.arguments ? { arguments: next.arguments } : {}),
            ...(scope ? { scope } : {}),
          })
        }
        onValidChange={onValidChange}
        forCheck={checkTitle}
      />
      <div className={`${FIELD_BOX} space-y-2`}>
        <Label htmlFor={scopeId} className="text-xs">
          Scope to leave out
        </Label>
        <p id={`${scopeId}-hint`} className="text-xs text-muted-foreground">
          Access is requested without this scope before the tool is called.
        </p>
        <Input
          id={scopeId}
          value={scope}
          onChange={(event) =>
            change({
              toolName: probe?.toolName ?? "",
              ...(probe?.arguments ? { arguments: probe.arguments } : {}),
              ...(event.target.value.trim()
                ? { scope: event.target.value.trim() }
                : {}),
            })
          }
          placeholder="orders:write"
          className="h-8 text-xs"
          aria-describedby={`${scopeId}-hint`}
        />
      </div>
    </div>
  );
}
