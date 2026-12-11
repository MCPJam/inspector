import { useId } from "react";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import { SegmentedControl } from "@/components/ui/json-editor/segmented-control";
import { CLIENT_DECISION_PREDICATE_KINDS } from "@mcpjam/sdk/predicates";
import type { Predicate } from "@/shared/eval-matching";

type DecisionPredicate = Extract<Predicate, { type: "serverAsked" | "approvalDecided" }>;

/** Kinds offered only with `eval-recorded-cases`; saved ones stay editable without it. */
export const DECISION_CHECK_KINDS: ReadonlySet<string> = new Set(
  CLIENT_DECISION_PREDICATE_KINDS,
);

/** Fields for the two checks that read the questions and approvals a run recorded. */
export function DecisionCheckFields({
  predicate,
  onChange,
  readOnly,
}: {
  predicate: DecisionPredicate;
  onChange: (next: Predicate) => void;
  readOnly: boolean;
}) {
  const firstId = useId();
  const serverId = useId();
  const withServer = (value: string): DecisionPredicate => {
    const next = { ...predicate };
    if (value.trim()) next.server = value;
    else delete next.server;
    return next;
  };
  const server = (
    <div className="space-y-1">
      <Label htmlFor={serverId} className="text-[11px]">Server (optional)</Label>
      <Input
        id={serverId}
        value={predicate.server ?? ""}
        onChange={(event) => onChange(withServer(event.target.value))}
        placeholder="Any server"
        className="h-9 text-sm"
        disabled={readOnly}
      />
    </div>
  );
  if (predicate.type === "serverAsked") {
    return (
      <div className="space-y-2">
        <div className="space-y-1">
          <Label htmlFor={firstId} className="text-[11px]">Question contains</Label>
          <Input
            id={firstId}
            value={predicate.messageContains}
            onChange={(event) => onChange({ ...predicate, messageContains: event.target.value })}
            placeholder="e.g. Which city?"
            className="h-9 text-sm"
            disabled={readOnly}
          />
        </div>
        {server}
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <div className="space-y-1">
        <Label htmlFor={firstId} className="text-[11px]">Tool</Label>
        <Input
          id={firstId}
          value={predicate.toolName}
          onChange={(event) => onChange({ ...predicate, toolName: event.target.value })}
          placeholder="e.g. book_flight"
          className="h-9 text-sm"
          disabled={readOnly}
        />
      </div>
      <div className="space-y-1">
        <span className="text-[11px] font-medium">Decision</span>
        <SegmentedControl<"approved" | "denied">
          value={predicate.decision}
          onChange={(decision) => onChange({ ...predicate, decision })}
          disabled={readOnly}
          options={[
            { value: "approved", label: "Approved" },
            { value: "denied", label: "Denied" },
          ]}
        />
      </div>
      {server}
    </div>
  );
}
