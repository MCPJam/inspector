/**
 * The replies and approval rules a case carries (`inputAnswers`,
 * `toolApprovals`): what the run answers when a server asks, and how it
 * decides a tool call that needs approval, at whichever step either comes.
 */
import { MessageSquareReply, ShieldCheck, ShieldX } from "lucide-react";
import type { InputAnswer, ToolApproval } from "@mcpjam/sdk/contract";
import type { CaseStepsDraft, DraftEdit } from "./case-step-edits";
import { StepMenu, StepRow, StepSection } from "./case-step-parts";

function answerRow(answer: InputAnswer) {
  const values = Object.values(answer.content ?? {}).map(String).join(", ");
  const reply = answer.action === "accept" ? values || "Accepted" : answer.action === "decline" ? "Declined" : "Cancelled";
  const asked = answer.message ? `a question containing “${answer.message}”` : "a question";
  const from = answer.tool ? ` from ${answer.tool}` : "";
  return {
    Icon: MessageSquareReply,
    label: "When asked",
    value: answer.message ?? answer.tool ?? "Any question",
    extra: `→ ${reply}`,
    detail: `Sent when ${answer.server ?? "a server"} asks ${asked}${from}, whichever step it comes in.`,
  };
}

function approvalRow(rule: ToolApproval) {
  const approve = rule.action === "approve";
  const times = rule.times ? `, up to ${rule.times} ${rule.times === 1 ? "time" : "times"} in a run` : "";
  return {
    Icon: approve ? ShieldCheck : ShieldX,
    label: approve ? "Approve" : "Deny",
    value: rule.tool,
    extra: rule.server ? `on ${rule.server}` : undefined,
    detail: `${approve ? "Approves" : "Denies"} ${rule.tool} whenever the run asks${times}.`,
  };
}

const without = <T,>(list: T[] | undefined, index: number) => list?.filter((_, at) => at !== index);

export function RepliesSection({
  draft,
  readOnly,
  openKey,
  onToggle,
  onEdit,
}: {
  draft: CaseStepsDraft;
  readOnly: boolean;
  openKey: string | null;
  onToggle: (key: string) => void;
  onEdit: (edit: DraftEdit) => void;
}) {
  const rows = [
    ...(draft.inputAnswers ?? []).map((answer, index) => ({
      key: `reply:answer:${index}`,
      ...answerRow(answer),
      remove: (current: CaseStepsDraft) => ({ ...current, inputAnswers: without(current.inputAnswers, index) }),
    })),
    ...(draft.toolApprovals ?? []).map((rule, index) => ({
      key: `reply:approval:${index}`,
      ...approvalRow(rule),
      remove: (current: CaseStepsDraft) => ({ ...current, toolApprovals: without(current.toolApprovals, index) }),
    })),
  ];
  if (!rows.length) return null;
  return (
    <StepSection
      marker={<MessageSquareReply className="size-4" aria-hidden />}
      id="case-steps-replies"
      anchor="replies"
      title="Replies and approvals"
      subtitle="Used whenever the run asks, in any order."
    >
      <ul className="space-y-2">
        {rows.map((row) => (
          <StepRow
            key={row.key}
            anchor={row.key}
            open={openKey === row.key}
            onToggle={() => onToggle(row.key)}
            Icon={row.Icon}
            iconClass="text-info"
            label={row.label}
            value={row.value}
            extra={row.extra}
            menu={
              readOnly ? null : (
                <StepMenu
                  label={`${row.label.toLowerCase()} ${row.value}`}
                  items={[{ label: "Remove", onSelect: () => onEdit(row.remove) }]}
                />
              )
            }
          >
            <p className="text-[13px] text-card-foreground">{row.detail}</p>
          </StepRow>
        ))}
      </ul>
    </StepSection>
  );
}
