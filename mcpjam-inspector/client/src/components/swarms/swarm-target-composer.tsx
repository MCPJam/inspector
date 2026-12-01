/**
 * Swarm's clients-and-servers section on Describe.
 *
 * The pickers come from the shared {@link EnvironmentComposer}; this wrapper
 * owns only what is swarm's: the section copy, the cloud-execution framing, the
 * empty states, and the draft action.
 */
import { useCallback, type ReactNode } from "react";
import { Button } from "@mcpjam/design-system/button";
import { RequiredMark } from "@/components/shared/required-mark";
import { CloudRunBadge } from "@/components/computer/CloudRunBadge";
import type { CloudServerBlockCopy } from "@/lib/cloud-server-readiness";
import { CloudUnreachableNotice } from "@/components/computer/CloudUnreachableNotice";
import {
  EnvironmentComposer,
  SWARM_COMPOSER_SLOTS,
} from "@/components/environment-composer/environment-composer";
import {
  isComposeMode,
  type EnvironmentComposerState,
} from "@/components/environment-composer/environment-stack";
import { MAX_ENVIRONMENTS_PER_JOURNEY } from "@/components/swarms/journey-environments";
import { SwarmProductionNotice } from "@/components/swarms/swarm-production-notice";
import { useComputersEnabled } from "@/hooks/useComputersEnabled";
import { useSandboxImagesEnabled } from "@/hooks/useSandboxImagesEnabled";
import { useEphemeralCloudAvailable } from "@/hooks/useProjectComputer";
import { useProjectEnvironmentsEnabled } from "@/hooks/useProjectEnvironmentsEnabled";
import { useSkillsEnabled } from "@/hooks/useSkillsEnabled";
import type { ProjectEnvironmentView } from "@/hooks/useProjectEnvironments";
import { navigateApp, routePaths } from "@/lib/app-navigation";
import { saveTentativeCastle } from "@/lib/tentative-castle-drafts";
import { toast } from "@/lib/toast";

export function SwarmTargetComposer({
  projectId,
  environments,
  environmentsLoading,
  value,
  onChange,
  draftNameHint,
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
  /** Used for draft naming. */
  draftNameHint?: string;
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
  const skillsEnabled = useSkillsEnabled();
  const computersEnabled = useComputersEnabled();
  // The draft's image pin rides its own flag; the cloud-run badge and the
  // unreachable notice below stay on `computers-enabled`.
  const sandboxImagesEnabled = useSandboxImagesEnabled();
  const environmentsEnabled = useProjectEnvironmentsEnabled();
  const ephemeralCloudAvailable = useEphemeralCloudAvailable();
  // `false` only from a real server answer — loading / fetch failure never
  // paints the warning. The image pill disables its own options on the same
  // signal; this only EXPLAINS the block, in swarm's terms.
  const sandboxCloudUnreachable =
    computersEnabled && ephemeralCloudAvailable === false;
  const composeMode = isComposeMode(value);
  const stackName = draftNameHint?.trim() || "Swarm setup";
  const hasLiveEnvironments = environments.some((e) => !e.archivedAt);

  const handleSaveDraft = useCallback(() => {
    const saved = saveTentativeCastle(projectId, {
      name: stackName,
      hostIds: value.stack.hostIds,
      serverAttachmentId: value.stack.serverAttachmentId,
      skillSelection: skillsEnabled ? value.stack.skillSelection : null,
      computerEnvironmentId: sandboxImagesEnabled
        ? value.stack.computerEnvironmentId
        : null,
    });
    if (!saved) {
      toast.error("Could not save draft on this device.");
      return;
    }
    toast.success("Draft saved — open Environments to finish it.");
  }, [
    projectId,
    sandboxImagesEnabled,
    skillsEnabled,
    stackName,
    value.stack.computerEnvironmentId,
    value.stack.hostIds,
    value.stack.serverAttachmentId,
    value.stack.skillSelection,
  ]);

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
          className="text-lg font-semibold leading-tight text-card-foreground"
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
          slots={SWARM_COMPOSER_SLOTS}
          layout="grid"
          showTargetCount={false}
          emptyServerLabel="Pick a server or group"
          serverOptional={false}
          projectId={projectId}
          environments={environments}
          value={value}
          onChange={onChange}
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

        {environmentsEnabled && composeMode ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              data-testid="new-swarm-save-draft"
              onClick={handleSaveDraft}
            >
              Save draft
            </Button>
          </div>
        ) : null}

        {environmentsEnabled && environmentsLoading ? (
          <p className="text-sm leading-relaxed text-muted-foreground">
            Loading saved environments…
          </p>
        ) : environmentsEnabled &&
          !hasLiveEnvironments &&
          value.stack.hostIds.length === 0 ? (
          <p className="text-sm leading-relaxed text-muted-foreground">
            Pick clients to set up this environment, or{" "}
            <button
              type="button"
              className="underline underline-offset-2 hover:text-foreground"
              onClick={() => navigateApp(routePaths.environments)}
            >
              open Environments
            </button>
            .
          </p>
        ) : !environmentsEnabled && value.stack.hostIds.length === 0 ? (
          <p className="text-sm leading-relaxed text-muted-foreground">
            Pick clients above to choose where this swarm runs.
          </p>
        ) : null}
        {children}
      </div>
    </section>
  );
}
