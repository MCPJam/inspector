import { useEffect } from "react";
import {
  taskCheckUsesInput,
  isTasksToolCheck,
  type MCPTasksCheckId,
  type MCPTasksToolCheckId,
} from "@mcpjam/sdk/browser";
import {
  CheckToolField,
  ConformanceProbeField,
  TaskAnswersField,
  type ProbeTools,
} from "./ConformanceProbeField";
import type {
  ConformanceProbe,
  ConformanceProbes,
} from "@/hooks/use-conformance-probes";

const HINTS: Partial<Record<MCPTasksCheckId, string>> = {
  "tasks-result-type-discipline":
    "Choose a tool that creates a task when Tasks support is declared.",
  "tasks-created-task-readable":
    "Choose a tool that creates a task. The task is read once, right after it is created.",
  "tasks-ttl-shape":
    "Choose a task whose lifetime and timestamps can be inspected.",
  "tasks-ttl-integer-shape":
    "Checks the task's numeric fields across its observed states.",
  "tasks-mcp-name-routing":
    "Checks that task requests include the task ID in the routing header.",
  "tasks-undeclared-capability-rejected":
    "Uses a separate task to try methods without their capability declarations.",
  "tasks-undeclared-capability-names-requirements":
    "Checks that rejected methods name their required capabilities.",
  "tasks-inline-result":
    "Choose a task that finishes successfully to check its completed result.",
  "tasks-status-payload-shape":
    "Checks the states this task reaches; states it never reaches are not tested.",
  "tasks-get-status-valid":
    "Checks the status in every tasks/get answer for this task.",
  "tasks-update-ack-shape":
    "Choose a task that waits for input, then supply the answers below.",
  "tasks-input-requests-complete":
    "Choose a task that waits for input. No answers are sent.",
  "tasks-input-request-key-not-reused":
    "Choose a task that waits for input, then supply the answers below.",
  "tasks-input-request-key-one-request":
    "Choose a task that waits for input. Its requests are read several times and compared.",
  "tasks-input-request-keys-unique":
    "Choose a task that waits for input, then supply the answers below.",
  "tasks-cancel-ack-shape":
    "Choose a task that stays running long enough to receive cancellation.",
  "tasks-undeclared-creation-refused":
    "Calls the tool without declaring Tasks support.",
  "tasks-partial-update-keeps-unanswered":
    "Choose a task that asks for two or more inputs at once, then answer only one of them below.",
  "tasks-listen-no-progress-or-log":
    "Choose a tool that creates a task. The check listens for that task's notifications while it runs.",
};
interface SettingsProps {
  tools: ProbeTools;
  probes: ConformanceProbes;
  onChange: (probes: ConformanceProbes) => void;
}
/**
 * Shown with the suite off too, so the tool every row starts with is always
 * in view. A new tool here fills every row, replacing the rows' own picks.
 * Its draft blocks Run only while a picked check uses it.
 */
export function TasksSuiteDefaults({
  tools,
  probes,
  onChange,
  onValidChange,
}: SettingsProps & {
  onValidChange: (part: string, valid: boolean) => void;
}) {
  return (
    <div className="my-3 space-y-2">
      <p className="text-sm font-medium">Tasks suite default</p>
      <ConformanceProbeField
        probeKey="tasksProbe"
        tools={tools}
        probe={probes.tasksProbe}
        onChange={(probe) => {
          const next = { ...probes };
          if (probe) next.tasksProbe = probe;
          else delete next.tasksProbe;
          // `{}`, not a missing map: a saved map wins over older local picks.
          if (
            probe?.toolName !== probes.tasksProbe?.toolName &&
            Object.keys(probes.tasksOverrides ?? {}).length > 0
          )
            next.tasksOverrides = {};
          onChange(next);
        }}
        onValidChange={(valid) => onValidChange("tasksProbe", valid)}
      >
        {probes.tasksProbe?.toolName && (
          <TaskAnswersField
            key={probes.tasksProbe.toolName}
            probe={probes.tasksProbe}
            onChange={(probe) => onChange({ ...probes, tasksProbe: probe })}
            onInvalidChange={(invalid) =>
              onValidChange("tasksProbeAnswers", !invalid)
            }
          />
        )}
      </ConformanceProbeField>
    </div>
  );
}

export function TasksCheckOverride({
  checkId,
  checkTitle,
  picked,
  tools,
  probes,
  onChange,
  onValidChange,
}: SettingsProps & {
  checkId: string;
  /** The row's title, so its dropdown has its own accessible name. */
  checkTitle?: string;
  picked: boolean;
  onValidChange: (part: string, valid: boolean) => void;
}) {
  if (!picked || !isTasksToolCheck(checkId)) return null;
  return (
    <SelectedTaskOverride
      checkId={checkId}
      checkTitle={checkTitle}
      tools={tools}
      probes={probes}
      onChange={onChange}
      onValidChange={onValidChange}
    />
  );
}
function SelectedTaskOverride({
  checkId,
  checkTitle,
  tools,
  probes,
  onChange,
  onValidChange,
}: SettingsProps & {
  checkId: MCPTasksToolCheckId;
  checkTitle?: string;
  onValidChange: (part: string, valid: boolean) => void;
}) {
  const override = probes.tasksOverrides?.[checkId];

  const setOverride = (probe?: ConformanceProbe) => {
    const tasksOverrides = { ...probes.tasksOverrides };
    if (probe) tasksOverrides[checkId] = probe;
    else delete tasksOverrides[checkId];
    onChange({ ...probes, tasksOverrides });
  };
  useEffect(() => () => onValidChange(`${checkId}:answers`, true), [checkId]);
  return (
    <div className="space-y-2">
      <CheckToolField
        probeKey="tasksProbe"
        tools={tools}
        inherited={probes.tasksProbe}
        override={override}
        checkTitle={checkTitle}
        hint={HINTS[checkId]}
        keepAnswers={taskCheckUsesInput(checkId)}
        onOverrideChange={setOverride}
        onValidChange={(valid) => onValidChange(checkId, valid)}
      >
        {taskCheckUsesInput(checkId) && override?.toolName ? (
          <TaskAnswersField
            key={override.toolName}
            probe={override}
            onChange={setOverride}
            onInvalidChange={(invalid) =>
              onValidChange(`${checkId}:answers`, !invalid)
            }
          />
        ) : null}
      </CheckToolField>
    </div>
  );
}
