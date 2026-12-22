/**
 * An Agent step in the steps editor (KES-1125): the instruction an agent
 * carries out as the user, the app it acts in, its budgets, and whether it may
 * approve tool calls the case has no rule for. Approving stays off unless the
 * author turns it on, so a one-line instruction never writes to a server by
 * default.
 */
import { useId } from "react";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import { Switch } from "@mcpjam/design-system/switch";
import { Textarea } from "@mcpjam/design-system/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import { MAX_AGENT_STEP_INSTRUCTION_CHARS } from "@mcpjam/sdk/contract";
import {
  invokableTools,
  type AvailableTool,
} from "@/components/evals/step-fields";
import type { AgentStep } from "@/shared/steps";
import {
  AGENT_BUDGETS,
  agentBudgetGap,
  agentBudgetValue,
  withAgentBudget,
  type AgentBudget,
} from "./agent-step-model";

/** Select needs a value; this one stands for "no app named". */
const LATEST_APP = "__latest_app__";
const APPROVE_LABEL = "Let the agent approve tool calls";

function BudgetField({
  step,
  budget,
  readOnly,
  onChange,
}: {
  step: AgentStep;
  budget: AgentBudget;
  readOnly: boolean;
  onChange: (next: AgentStep) => void;
}) {
  const id = useId();
  const { label, max, fallback } = AGENT_BUDGETS[budget];
  const gap = readOnly ? null : agentBudgetGap(step, budget);
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs font-medium">
        {label}
      </Label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={1}
        max={max}
        step={1}
        value={agentBudgetValue(step, budget)}
        placeholder={`Default ${fallback}`}
        readOnly={readOnly}
        aria-invalid={gap !== null}
        aria-describedby={gap ? `${id}-gap` : undefined}
        className="h-9 text-sm md:text-sm"
        onChange={(event) =>
          onChange(withAgentBudget(step, budget, event.target.value))
        }
      />
      {gap ? (
        <p id={`${id}-gap`} role="alert" className="text-xs text-destructive">
          {gap}
        </p>
      ) : null}
    </div>
  );
}

export function AgentStepCard({
  step,
  availableTools,
  readOnly,
  onChange,
}: {
  step: AgentStep;
  availableTools: AvailableTool[];
  readOnly: boolean;
  onChange: (next: AgentStep) => void;
}) {
  const approveId = useId();
  const appId = useId();
  const apps = [
    ...new Set(invokableTools(availableTools).map((tool) => tool.name)),
  ];
  if (step.toolName && !apps.includes(step.toolName))
    apps.unshift(step.toolName);
  const canApprove = step.canApprove === true;
  return (
    <div className="space-y-3" data-testid="agent-step-card">
      <div className="space-y-1.5">
        <Textarea
          aria-label="Agent instruction"
          value={step.instruction}
          rows={2}
          maxLength={MAX_AGENT_STEP_INSTRUCTION_CHARS}
          readOnly={readOnly}
          placeholder="Describe what the agent should do as the user"
          onChange={(event) =>
            onChange({ ...step, instruction: event.target.value })
          }
          className="min-h-[72px] resize-y rounded-lg border-input bg-card px-3.5 py-3 text-sm leading-[22px] text-card-foreground md:text-sm"
        />
        <p className="text-xs text-muted-foreground">
          Saved replies answer the questions they match. The agent answers the
          rest.
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor={appId} className="text-xs font-medium">
            App (tool)
          </Label>
          <Select
            value={step.toolName ?? LATEST_APP}
            disabled={readOnly}
            onValueChange={(value) => {
              const next = { ...step };
              if (value === LATEST_APP) delete next.toolName;
              else next.toolName = value;
              onChange(next);
            }}
          >
            <SelectTrigger id={appId} className="h-9 w-full text-sm font-normal">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={LATEST_APP}>Latest app shown</SelectItem>
              {apps.map((name) => (
                <SelectItem key={name} value={name}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <BudgetField
          step={step}
          budget="maxActions"
          readOnly={readOnly}
          onChange={onChange}
        />
        <BudgetField
          step={step}
          budget="timeoutSeconds"
          readOnly={readOnly}
          onChange={onChange}
        />
      </div>
      <div className="space-y-0.5">
        <div className="flex items-center gap-2">
          <Switch
            id={approveId}
            checked={canApprove}
            disabled={readOnly}
            aria-describedby={`${approveId}-help`}
            onCheckedChange={(on) => {
              const next = { ...step };
              if (on) next.canApprove = true;
              else delete next.canApprove;
              onChange(next);
            }}
          />
          <Label
            htmlFor={approveId}
            className="text-xs font-normal text-foreground"
          >
            {APPROVE_LABEL}
          </Label>
        </div>
        <p
          id={`${approveId}-help`}
          className="pl-10 text-xs text-muted-foreground"
        >
          {canApprove
            ? "The agent approves or denies calls that no approval rule covers."
            : "Calls that no approval rule covers are denied."}
        </p>
      </div>
    </div>
  );
}
