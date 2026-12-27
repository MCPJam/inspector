/**
 * The Apps check `ui-tool-result-content-present` calls one UI tool and reads
 * its result. Nothing says which UI tool is safe to call, so the operator
 * names it under the check's row. Only tools that link a UI resource are
 * offered: the check cannot grade any other tool.
 */
import { useMemo } from "react";
import type { ConformanceProbe } from "@/hooks/use-conformance-probes";
import {
  ConformanceProbeField,
  type ProbeCopy,
  type ProbeTools,
} from "./ConformanceProbeField";

const COPY: ProbeCopy = {
  label: "UI tool to call",
  hint: "Called once. Pick a tool that shows a UI and is safe to call.",
  unsetHint: "Without a tool, this check is skipped.",
};

export function UiToolResultField({
  tools,
  probe,
  checkTitle,
  onChange,
  onValidChange,
}: {
  tools: ProbeTools;
  probe: ConformanceProbe | undefined;
  checkTitle?: string;
  onChange: (probe: ConformanceProbe | undefined) => void;
  /** False while the tool's Raw JSON arguments hold text that does not parse. */
  onValidChange: (valid: boolean) => void;
}) {
  const uiTools = useMemo(
    () => ({ ...tools, tools: tools.tools.filter((tool) => tool.linksUi) }),
    [tools],
  );
  // A saved tool the server still lists, but no longer with a UI.
  const lostUi =
    probe !== undefined &&
    tools.status === "ready" &&
    tools.tools.some((tool) => tool.name === probe.toolName && !tool.linksUi);
  return (
    <div className="space-y-2">
      <ConformanceProbeField
        copy={COPY}
        tools={uiTools}
        probe={probe}
        forCheck={checkTitle}
        onChange={(next) => {
          // Only its tool and arguments: no level or answers.
          if (!next) return onChange(undefined);
          const { level: _level, inputResponses: _answers, ...own } = next;
          onChange(own);
        }}
        onValidChange={onValidChange}
      />
      {lostUi ? (
        <p className="text-xs text-muted-foreground" role="status">
          {probe.toolName} no longer shows a UI, so this check cannot run. Pick
          another tool.
        </p>
      ) : null}
    </div>
  );
}
