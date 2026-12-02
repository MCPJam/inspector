/**
 * Swarm's clients-and-servers section on Describe.
 *
 * The pickers come from the shared {@link EnvironmentComposer}; this wrapper
 * owns the section copy, the cloud-execution framing, and empty states.
 */
import type { ReactNode } from "react";
import { RequiredMark } from "@/components/shared/required-mark";
import { CloudRunBadge } from "@/components/computer/CloudRunBadge";
import type { CloudServerBlockCopy } from "@/lib/cloud-server-readiness";
import { CloudUnreachableNotice } from "@/components/computer/CloudUnreachableNotice";
import {
  EnvironmentComposer,
  type ComposerSlot,
} from "@/components/environment-composer/environment-composer";
import type { EnvironmentComposerState } from "@/components/environment-composer/environment-stack";
import { MAX_ENVIRONMENTS_PER_JOURNEY } from "@/components/swarms/journey-environments";
import { SwarmProductionNotice } from "@/components/swarms/swarm-production-notice";
import { useComputersEnabled } from "@/hooks/useComputersEnabled";
import { useEphemeralCloudAvailable } from "@/hooks/useProjectComputer";
import type { ProjectEnvironmentView } from "@/hooks/useProjectEnvironments";
import { navigateApp, routePaths } from "@/lib/app-navigation";

const DESCRIBE_SLOTS: readonly ComposerSlot[] = [
  "servers",
  "skills",
  "clients",
  "models",
  "computers",
];

export function SwarmTargetComposer({
  projectId,
  environments,
  environmentsLoading = false,
  value,
  onChange,
  disabled = false,
  serverBlock = null,
  required = false,
  children,
}: {
  projectId: string;
  environments: ProjectEnvironmentView[];
  environmentsLoading?: boolean;
  value: EnvironmentComposerState;
  onChange: (next: EnvironmentComposerState) => void;
  disabled?: boolean;
  /**
   * Why the current selection can't back a cloud run, from
   * `describeCloudServerBlock`. The owning flow computes it because it also
   * gates its primary action on it; this only paints it, next to the pickers
   * that fix it.
   */
  serverBlock?: CloudServerBlockCopy | null;
  /** Renders the required marker beside the label. The caller still owns gating. */
  required?: boolean;
  children?: ReactNode;
}) {
  const computersEnabled = useComputersEnabled();
  const ephemeralCloudAvailable = useEphemeralCloudAvailable();
  // `false` only from a real server answer — loading / fetch failure never
  // paints the warning. The image pill disables its own options on the same
  // signal; this only EXPLAINS the block, in swarm's terms.
  const sandboxCloudUnreachable =
    computersEnabled && ephemeralCloudAvailable === false;
  const blockAction = serverBlock?.action;

  return (
    <section
      aria-labelledby="new-swarm-environment-heading"
      className="min-w-0 space-y-3"
      data-testid="new-swarm-target-composer"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3
          id="new-swarm-environment-heading"
          className="text-lg font-medium leading-tight text-card-foreground"
        >
          Environment
          {required ? <RequiredMark /> : null}
        </h3>
        {computersEnabled ? (
          <CloudRunBadge
            tooltip="Swarm sessions run their computer commands in disposable MCPJam cloud sandboxes — never on the machine running this inspector."
            data-testid="new-swarm-cloud-run-badge"
          />
        ) : null}
      </div>

      <div className="space-y-3 rounded-lg border border-border bg-card p-4 text-card-foreground">
        <EnvironmentComposer
          slots={DESCRIBE_SLOTS}
          layout="grid"
          showTargetCount={false}
          emptyServerLabel="Pick a server or group"
          serverOptional={false}
          projectId={projectId}
          environments={environments}
          value={value}
          onChange={onChange}
          onReplaceSavedSetup={
            environmentsLoading
              ? undefined
              : () => onChange({ ...value, environmentIds: [], customized: true })
          }
          maxTargets={MAX_ENVIRONMENTS_PER_JOURNEY}
          disabled={disabled}
          testIdPrefix="new-swarm"
        />

        {sandboxCloudUnreachable ? (
          <CloudUnreachableNotice
            data-testid="new-swarm-cloud-unreachable"
            message="Swarm computer commands need an MCPJam cloud sandbox, which this inspector can't run."
            detail="Runs without a computer can continue; sandbox-backed sessions would fail. Picking a new sandbox image is disabled — clear an existing one with Computer · default."
          />
        ) : null}

        {serverBlock ? (
          <CloudUnreachableNotice
            data-testid="new-swarm-server-unreachable"
            message={serverBlock.message}
            detail={serverBlock.detail}
            // The copy module grades the tone and decides whether there is a way
            // out; this layer only knows how to get there.
            tone={serverBlock.tone}
            {...(blockAction
              ? {
                  action: {
                    label: blockAction.label,
                    onClick: () => navigateApp(routePaths[blockAction.route]),
                  },
                }
              : {})}
          />
        ) : null}

        <SwarmProductionNotice data-testid="new-swarm-production-notice" />

        {value.stack.hostIds.length === 0 ? (
          <p className="text-sm leading-relaxed text-muted-foreground">
            Pick clients above to choose where this swarm runs.
          </p>
        ) : null}
        {children}
      </div>
    </section>
  );
}
