/**
 * The open checkpoint, in the activity rail: what is left to decide, then the
 * one button that approves the rest.
 */
import { useState, type ReactNode } from "react";
import { Check, Circle, Loader2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Card } from "@mcpjam/design-system/card";
import { ErrorCard } from "@/components/ui/error-card";
import { reportWriteFailure, type ReportWriteFailure } from "./report-errors";

export type CheckpointTodo = { label: string; done: boolean };

export function CheckpointCard({
  number,
  title,
  todos,
  children,
  approveLabel,
  approvingLabel,
  blockedReason,
  failureTitle,
  onApprove,
}: {
  number: 1 | 2 | 3;
  title: string;
  todos: readonly CheckpointTodo[];
  children?: ReactNode;
  approveLabel: string;
  approvingLabel: string;
  /** Why approval is blocked; `undefined` once everything is answered. */
  blockedReason?: string;
  /** The error card's title when approval fails, such as "Couldn't approve the inventory". */
  failureTitle: string;
  onApprove: () => Promise<unknown>;
}) {
  const [approving, setApproving] = useState(false);
  const [failure, setFailure] = useState<ReportWriteFailure>();
  const approve = async () => {
    setApproving(true);
    setFailure(undefined);
    try {
      await onApprove();
    } catch (error) {
      setFailure(reportWriteFailure(failureTitle, error));
    } finally {
      setApproving(false);
    }
  };
  return (
    <Card
      role="region"
      className="gap-3 p-4 shadow-none"
      data-testid={`checkpoint-${number}`}
      aria-labelledby={`checkpoint-${number}-title`}
    >
      <div>
        <p className="text-xs text-muted-foreground">
          Checkpoint {number} of 3
        </p>
        <h2
          id={`checkpoint-${number}-title`}
          className="text-base font-semibold text-card-foreground"
        >
          {title}
        </h2>
      </div>
      {todos.length > 0 ? (
        <ul className="space-y-1.5 text-sm text-foreground">
          {todos.map((todo) => (
            <li key={todo.label} className="flex items-start gap-2">
              {todo.done ? (
                <Check
                  className="mt-0.5 size-4 shrink-0 text-success"
                  aria-label="Done"
                />
              ) : (
                <Circle
                  className="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  aria-label="To do"
                />
              )}
              <span>{todo.label}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {children ? (
        <div className="space-y-2 text-sm text-muted-foreground">
          {children}
        </div>
      ) : null}
      <Button
        className="w-full"
        disabled={approving || blockedReason !== undefined}
        onClick={() => void approve()}
        data-testid={`approve-checkpoint-${number}`}
      >
        {approving ? (
          <Loader2
            className="size-4 animate-spin motion-reduce:animate-none"
            aria-hidden
          />
        ) : null}
        {approving ? approvingLabel : approveLabel}
      </Button>
      {blockedReason ? (
        <p className="text-xs text-muted-foreground">{blockedReason}</p>
      ) : null}
      {failure ? (
        <ErrorCard
          error={failure.error}
          onRetry={failure.retryable ? () => void approve() : undefined}
        />
      ) : null}
      <p className="text-xs text-muted-foreground">
        Your name and the time are recorded with the approval.
      </p>
    </Card>
  );
}
