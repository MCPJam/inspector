/**
 * The environment composer: one strip that lets a surface say where a run
 * executes, either by picking saved environments or by composing a loose stack.
 *
 *  Environments — picking one SEEDS the stack from it, which is what makes
 *                 "same setup, different client" a one-click edit.
 *  Stack — clients (the fan-out axis) plus the shared slots a client runs under
 *          (server group, pinned skills, sandbox image).
 *
 * PURE PRESENTATION, like the {@link EnvironmentPicker} it sits on top of: it
 * owns no persistence and no resolution. The caller holds the state and decides
 * what committing means — a Convex write per edit for a saved eval suite,
 * nothing at all until launch for a swarm draft. That split is what lets one
 * component serve a commit-on-every-toggle surface and an ephemeral one.
 *
 * Surface-specific chrome is deliberately NOT here: section copy, empty states,
 * draft actions, compare buttons. Wrap it and add those.
 *
 * `environments` is injected rather than queried so a caller can overlay rows it
 * just created (Swarms does, while the live query catches up) and so tests don't
 * need a Convex provider.
 */
import { Fragment, useCallback, useMemo, type ReactNode } from "react";
import { useConvexAuth } from "convex/react";
import { Button } from "@mcpjam/design-system/button";
import { toast } from "@/lib/toast";
import { EnvironmentPicker } from "@/components/project-environments/environment-picker";
import { ServerPicker } from "@/components/hosts/server-picker";
import { ClientsPill } from "@/components/environment-composer/clients-pill";
import { ModelsPill } from "@/components/environment-composer/models-pill";
import { SkillsPill } from "@/components/environment-composer/skills-pill";
import { stackSkillChoices } from "@/components/environment-composer/stack-skills";
import { SandboxImagePill } from "@/components/environment-composer/sandbox-image-pill";
import {
  composerStateFromEnvironments,
  composerTargetCount,
  emptyEnvironmentStack,
  emptyModelSelection,
  environmentsCarryModels,
  environmentsCarryPluginPins,
  environmentsExceedOneStack,
  modelChoiceCount,
  type EnvironmentComposerState,
  type EnvironmentStack,
  type TargetBudgetContext,
} from "@/components/environment-composer/environment-stack";
import { useHostList } from "@/hooks/useClients";
import { useHostDetails } from "@/hooks/use-host-harness-targets";
import { harnessTargetOfHost } from "@/lib/harness-model-locks";
import { useSandboxImagesEnabled } from "@/hooks/useSandboxImagesEnabled";
import { useModelMatrixCapability } from "@/hooks/use-model-matrix-capability";
import { useProjectEnvironmentsEnabled } from "@/hooks/useProjectEnvironmentsEnabled";
import { useSkillsEnabled } from "@/hooks/useSkillsEnabled";
import type { ProjectEnvironmentView } from "@/hooks/useProjectEnvironments";
import { cn } from "@/lib/utils";

export type ComposerSlot =
  | "environments"
  | "clients"
  | "servers"
  | "skills"
  | "computers"
  | "models";

/** Default strip: no models slot. Evals opt in via `slots`. */
export const DEFAULT_COMPOSER_SLOTS: ComposerSlot[] = [
  "environments",
  "clients",
  "servers",
  "skills",
  "computers",
];

export const EVALS_COMPOSER_SLOTS: ComposerSlot[] = [
  ...DEFAULT_COMPOSER_SLOTS,
  "models",
];

export const SWARM_COMPOSER_SLOTS: ComposerSlot[] = [
  "servers",
  "skills",
  "clients",
  "models",
  "computers",
  "environments",
];

const STRIP_ORDER: ComposerSlot[] = [
  "environments",
  "clients",
  "models",
  "servers",
  "skills",
  "computers",
];

const GRID_SLOT_LABELS: Record<ComposerSlot, string> = {
  environments: "Saved environments",
  servers: "Server",
  skills: "Skills",
  clients: "Clients",
  models: "Models",
  computers: "Computer",
};

export function EnvironmentComposer({
  projectId,
  environments,
  value,
  onChange,
  maxTargets = 10,
  disabled = false,
  testIdPrefix,
  inModal = false,
  environmentPickerFooter,
  className,
  slots = DEFAULT_COMPOSER_SLOTS,
  clientDefaultHostId,
  emptyServerLabel = "Servers · client default",
  serverOptional = true,
  environmentsVocabulary = "environment",
  showTargetCount = true,
  layout = "strip",
  lockedSlots,
  onReplaceSavedSetup,
  pendingServer = null,
  serverInvalid,
  serverDescribedBy,
}: {
  projectId: string;
  /** Selectable saved environments. Archived rows are filtered out here. */
  environments: ProjectEnvironmentView[];
  value: EnvironmentComposerState;
  onChange: (next: EnvironmentComposerState) => void;
  /** Fan-out cap. `1` makes both rows single-select. */
  maxTargets?: number;
  disabled?: boolean;
  /**
   * Which pills to offer. `models` stays out of the default and is opted
   * into by Evals and Swarms. Surfaces without it lock model-bearing stacks
   * so they cannot silently shed their override.
   */
  slots?: readonly ComposerSlot[];
  /** Client whose inherited model the composer is previewing. */
  clientDefaultHostId?: string;
  /** Empty-state label for the servers pill; a surface that REQUIRES one must say so. */
  emptyServerLabel?: string;
  /** `false` where submit gates on a server: the clear would only empty a field the form refuses. */
  serverOptional?: boolean;
  /**
   * Slots this surface refuses to let anyone change, each with the reason.
   *
   * Distinct from `disabled`, which is the strip being busy or unavailable —
   * this is a standing rule about one control, and the reason is the whole
   * point. A locked pill stays visible and stays reachable: pressing it says
   * why rather than doing nothing, which is what a plain greyed-out control
   * offers someone who does not already know the rule.
   *
   * `environments` is lockable for a reason found in review: picking a saved
   * environment RE-SEEDS the client and the server group (see
   * `handleEnvironmentsChange`), so a surface that locks those two and leaves
   * this one open has not locked anything — the same change is one pill to the
   * left.
   */
  lockedSlots?: Partial<Record<"clients" | "servers" | "environments", string>>;
  /** Let a caller without an environment picker replace a locked selection. */
  onReplaceSavedSetup?: () => void;
  /** Evaluate calls the saved-environment picker Clients. */
  environmentsVocabulary?: "environment" | "client";
  /** A caller rendering its own execution plan can hide the inline count. */
  showTargetCount?: boolean;
  /** Labeled grid fields render in the order supplied by `slots`. */
  layout?: "strip" | "grid";
  /**
   * Prefix for this surface's test ids. The suffixes are historical (Swarms was
   * the first surface, hence "target"/"lego") — they are not composer concepts.
   */
  testIdPrefix?: string;
  /**
   * Render the popovers INLINE rather than portalled, for callers inside a Radix
   * Dialog. A portalled popover lands outside the dialog, where the modal
   * overlay's `pointer-events: none` swallows every click — so without this a
   * dialog's environment picker looks present and cannot be used. Same escape
   * hatch, same name, as `EnvironmentPicker` and `ServerPicker`.
   */
  inModal?: boolean;
  /** Forwarded into the environment picker's popover footer. */
  environmentPickerFooter?: ReactNode;
  /** Bare server shown in the Servers slot before its solo group is minted on submit. */
  pendingServer?: { id: string; name: string } | null;
  /** Validation attributes forwarded to the Servers trigger. */
  serverInvalid?: boolean;
  serverDescribedBy?: string;
  className?: string;
}) {
  const skillsEnabled = useSkillsEnabled();
  // The "computers" slot is the sandbox-image pill: it rides the
  // `sandbox-images-enabled` flag, not the personal-computer one.
  const sandboxImagesEnabled = useSandboxImagesEnabled();
  const environmentsEnabled = useProjectEnvironmentsEnabled();
  const { isAuthenticated } = useConvexAuth();
  const modelsOptedIn = slots.includes("models");
  const modelMatrix = useModelMatrixCapability(
    modelsOptedIn ? projectId : null,
  );
  const modelsEnabled = modelsOptedIn && modelMatrix === true;
  const { hosts } = useHostList({
    isAuthenticated,
    projectId: modelsEnabled ? projectId : null,
  });
  // The harness each selected client runs, so the models slot can disable the
  // models none of them can run (with the reason) instead of offering a pair
  // the run admission will refuse.
  const previewHostId = clientDefaultHostId ??
    (value.stack.hostIds.length === 1 ? value.stack.hostIds[0] : undefined);
  const hostDetails = useHostDetails(
    modelsEnabled && previewHostId
      ? [...value.stack.hostIds, previewHostId]
      : modelsEnabled ? value.stack.hostIds : [],
  );
  const previewHost = previewHostId ? hostDetails[previewHostId] : undefined;
  const harnessTargets = useMemo(
    () => value.stack.hostIds.map((hostId) => {
      const host = hostDetails[hostId];
      return host && !(host instanceof Error) ? harnessTargetOfHost(host) : undefined;
    }),
    [hostDetails, value.stack.hostIds],
  );
  // `slots` NARROWS, never widens: a slot must be both asked for by the caller
  // AND allowed by its flag. Omitting `slots` keeps DEFAULT_COMPOSER_SLOTS, so
  // every existing surface renders exactly the strip it rendered before.
  const environmentsSlotRequested = slots.includes("environments");
  const showEnvironmentsSlot = environmentsSlotRequested && environmentsEnabled;
  const showClientsSlot = slots.includes("clients");
  const showServersSlot = slots.includes("servers");
  const showSkillsSlot = slots.includes("skills") && skillsEnabled;
  const showComputersSlot =
    slots.includes("computers") && sandboxImagesEnabled;

  const liveEnvironments = useMemo(
    () => environments.filter((e) => !e.archivedAt),
    [environments],
  );
  /**
   * The selection cannot be round-tripped through a stack, so slot edits are
   * blocked — the user can still change the SELECTION, which is the way out.
   * Two distinct reasons, each with its own hint below:
   *
   *  - `"pins"`: an environment pins plugin versions. The stack has no plugin
   *    slot, so the first edit would resolve rows without the pins and the run
   *    would silently shed them. Holds even for a single environment.
   *  - `"collapse"`: two environments run on the same client (the stack fans
   *    out over `hostIds`, so they'd resolve to ONE row and drop a target), or
   *    they disagree on a shared slot the project has enabled.
   *
   * Only while `customized` is false: once the stack is authoritative there is
   * no saved selection left to lose.
   */
  const canReplaceSavedSetup = onReplaceSavedSetup !== undefined;
  const stackEditBlock = useMemo(() => {
    if (value.customized || value.environmentIds.length === 0) return null;
    const selected = value.environmentIds
      .map((id) => liveEnvironments.find((e) => e.environmentId === id))
      .filter((e): e is NonNullable<typeof e> => Boolean(e));
    if (selected.length !== value.environmentIds.length) {
      return canReplaceSavedSetup ? "missing" : null;
    }
    if (environmentsCarryPluginPins(selected)) return "pins";
    if (!modelsEnabled && environmentsCarryModels(selected)) return "models";
    return environmentsExceedOneStack(selected, {
      skillsEnabled,
      computersEnabled: sandboxImagesEnabled,
      modelsEnabled,
    })
      ? "collapse"
      : null;
  }, [
    canReplaceSavedSetup,
    liveEnvironments,
    modelsEnabled,
    sandboxImagesEnabled,
    skillsEnabled,
    value.customized,
    value.environmentIds,
  ]);
  const slotsDisabled = disabled || stackEditBlock !== null;

  /**
   * A locked pill, wrapped so the refusal is audible.
   *
   * The child is genuinely `disabled`, so it dispatches no click of its own —
   * `pointer-events-none` hands the press to this wrapper instead, which is
   * the only way to answer a click on a control that must not act.
   *
   * NOT a `<button>`: every pill's own trigger already is one, and a button
   * inside a button is invalid HTML (React says so, loudly) and two nested
   * interactive roles for a screen reader to reconcile. A span carrying the
   * role reaches the same place — pressed by mouse, reached by Tab, answered
   * on Enter and Space — with one interactive element in the tree.
   */
  const renderLocked = (reason: string, pill: ReactNode) => (
    <span
      role="button"
      tabIndex={0}
      aria-disabled
      className="inline-flex cursor-not-allowed rounded-lg [&>*]:pointer-events-none"
      onClick={() => toast.error(reason)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        // Space scrolls the page otherwise, which is the opposite of an answer.
        event.preventDefault();
        toast.error(reason);
      }}
      title={reason}
    >
      {pill}
    </span>
  );
  const withLock = (
    slot: "clients" | "servers" | "environments",
    pill: ReactNode,
  ) => {
    const reason = lockedSlots?.[slot];
    return reason ? renderLocked(reason, pill) : pill;
  };
  const testId = (suffix: string) =>
    testIdPrefix ? `${testIdPrefix}-${suffix}` : undefined;
  const choiceCount = modelChoiceCount(value.stack.modelSelection);
  const inheritedClientDefaultLabel = useMemo(() => {
    if (clientDefaultHostId) {
      const previewModel = hosts.find((host) => host.hostId === clientDefaultHostId)?.modelId;
      if (previewModel) return previewModel;
    }
    const selected = new Set(value.stack.hostIds);
    const modelIds = [
      ...new Set(
        hosts
          .filter((host) => selected.has(host.hostId) && host.modelId)
          .map((host) => host.modelId),
      ),
    ];
    return modelIds.length === 1 ? modelIds[0] : null;
  }, [clientDefaultHostId, hosts, value.stack.hostIds]);
  const budget: TargetBudgetContext = {
    hostCount: value.stack.hostIds.length,
    choiceCount,
    maxTargets,
  };
  const targetCount = composerTargetCount(value);

  const patchStack = useCallback(
    (patch: Partial<EnvironmentStack>) => {
      onChange({
        ...value,
        customized: true,
        stack: { ...value.stack, ...patch },
      });
    },
    [onChange, value],
  );

  const handleEnvironmentsChange = useCallback(
    (nextIds: string[]) => {
      const ids = nextIds.slice(0, maxTargets);
      /** Ids → the rows this client can see. Unknown ids simply contribute
       *  nothing, which is what an ad-hoc or deleted id should do here. */
      const resolve = (list: string[]) =>
        list
          .map((id) => liveEnvironments.find((e) => e.environmentId === id))
          .filter((e): e is NonNullable<typeof e> => Boolean(e));
      const added = ids.find((id) => !value.environmentIds.includes(id));
      if (added) {
        // ADDING is the one move that re-seeds: the user is asking to run a
        // saved thing, so the strip should show what that thing is, and any
        // previous customization is what they just replaced.
        //
        // Seeded from the WHOLE selection, not just the added row. The stack's
        // fan-out axis IS `hostIds`, so seeding one client would mean that the
        // first later edit — which flips `customized` and hands resolution to
        // the stack — silently drops every other selected environment from the
        // run. `composerStateFromEnvironments` also empties any shared slot the
        // selection disagrees on, rather than imposing the newest row's on all.
        const selected = resolve(ids);
        onChange({
          environmentIds: ids,
          // `environmentIds` stays exactly what the picker said — the helper's
          // own id/customized output is for seeding from PERSISTED state and
          // would drop an already-attached ad-hoc id the picker can only detach.
          stack:
            selected.length > 0
              ? composerStateFromEnvironments(selected, {
                  skillsEnabled,
                  computersEnabled: sandboxImagesEnabled,
                  modelsEnabled,
                }).stack
              : value.stack,
          customized: false,
        });
        return;
      }
      // REMOVING has to do two things that pull against each other: drop what
      // was detached, and keep edits the user can still see in the strip.
      const remaining = resolve(ids);
      if (!value.customized) {
        // Untouched: the stack is a pure mirror of the selection, so mirror it.
        onChange({
          environmentIds: ids,
          stack:
            remaining.length > 0
              ? composerStateFromEnvironments(remaining, {
                  skillsEnabled,
                  computersEnabled: sandboxImagesEnabled,
                  modelsEnabled,
                }).stack
              : emptyEnvironmentStack(),
          customized: false,
        });
        return;
      }
      // Customized: keep the slot edits, but drop the clients that ONLY the
      // removed environments contributed. Preserving the whole stack would make
      // a detach do nothing — resolution goes through `hostIds`, so the removed
      // environment's client would still get a run — and re-seeding instead
      // would throw away the edits.
      const keptHosts = new Set(remaining.map((e) => e.hostId));
      const removedHosts = new Set(
        resolve(value.environmentIds.filter((id) => !ids.includes(id))).map(
          (e) => e.hostId,
        ),
      );
      onChange({
        environmentIds: ids,
        stack: {
          ...value.stack,
          hostIds: value.stack.hostIds.filter(
            (hostId) => !removedHosts.has(hostId) || keptHosts.has(hostId),
          ),
        },
        customized: true,
      });
    },
    [
      liveEnvironments,
      maxTargets,
      modelsEnabled,
      onChange,
      sandboxImagesEnabled,
      skillsEnabled,
      value.environmentIds,
      value.customized,
      value.stack,
    ],
  );

  const slotControls: Record<ComposerSlot, ReactNode> = {
    environments: showEnvironmentsSlot
      ? withLock(
          "environments",
          <EnvironmentPicker
            projectId={projectId}
            value={
              maxTargets === 1
                ? value.environmentIds[0] ?? null
                : value.environmentIds
            }
            onChange={(next: string | string[] | null) =>
              handleEnvironmentsChange(
                Array.isArray(next) ? next : next ? [next] : [],
              )
            }
            multi={maxTargets > 1}
            max={maxTargets}
            disabled={disabled || Boolean(lockedSlots?.environments)}
            emptyLabel={
              environmentsVocabulary === "client"
                ? maxTargets === 1
                  ? "Select a client"
                  : "No clients · pick some"
                : maxTargets === 1
                  ? "Select an environment"
                  : "No environments · pick some"
            }
            headingLabel={
              environmentsVocabulary === "client"
                ? maxTargets > 1
                  ? "Clients · run order"
                  : "Clients"
                : undefined
            }
            emptyProjectLabel={
              environmentsVocabulary === "client"
                ? "No clients in this project yet."
                : undefined
            }
            triggerTestId={testId("environments-picker")}
            triggerAriaLabel={
              environmentsVocabulary === "client" ? "Clients" : "Environments"
            }
            inModal={inModal}
            footerSlot={environmentPickerFooter}
          />,
        )
      : null,
    clients: showClientsSlot
      ? withLock(
          "clients",
          <ClientsPill
            projectId={projectId}
            value={value.stack.hostIds}
            onChange={(hostIds) => patchStack({ hostIds })}
            max={maxTargets}
            disabled={slotsDisabled || Boolean(lockedSlots?.clients)}
            testId={testId("clients-picker")}
            showSelection={layout === "grid"}
            inModal={inModal}
            budget={budget}
          />,
        )
      : null,
    models: modelsEnabled ? (
      <ModelsPill
        projectId={projectId}
        // The stack's own contract says a state can genuinely arrive
        // without a selection (a draft persisted before the field existed),
        // and that a missed guard should read as "client defaults" rather
        // than throw mid-render. Every other reader here goes through
        // `modelChoiceCount`, which absorbs it; this was the one that
        // dereferenced the value directly.
        value={value.stack.modelSelection ?? emptyModelSelection()}
        onChange={(modelSelection) => patchStack({ modelSelection })}
        mode="multiple"
        disabled={slotsDisabled}
        testId={testId("models-picker")}
        variant={layout === "grid" ? "workspace" : "pill"}
        inModal={inModal}
        budget={budget}
        clientDefaultLabel={inheritedClientDefaultLabel}
        clientDefaultHost={previewHost instanceof Error ? undefined : previewHost ?? undefined}
        harnessTargets={harnessTargets}
      />
    ) : null,
    servers: showServersSlot
      ? withLock(
          "servers",
          <ServerPicker
            projectId={projectId}
            value={value.stack.serverAttachmentId}
            onChange={(serverAttachmentId) =>
              patchStack({ serverAttachmentId })
            }
            disabled={slotsDisabled || Boolean(lockedSlots?.servers)}
            emptyTriggerLabel={emptyServerLabel}
            triggerTestId={testId("servers-picker")}
            variant={layout === "grid" ? "field" : "pill"}
            onClearSelection={() =>
              patchStack({ serverAttachmentId: null })
            }
            offerClear={serverOptional}
            inModal={inModal}
            pendingServer={pendingServer}
            aria-invalid={serverInvalid}
            aria-describedby={serverDescribedBy}
          />,
        )
      : null,
    skills: showSkillsSlot ? (
      <SkillsPill
        projectId={projectId}
        value={value.stack.skillSelection}
        onChange={(skillSelection) => patchStack({ skillSelection })}
        // A saved environment's scope and server skills ride in its stack.
        {...stackSkillChoices(value.stack, patchStack)}
        disabled={slotsDisabled}
        testId={testId("skills-picker")}
        variant={layout === "grid" ? "field" : "pill"}
        inModal={inModal}
      />
    ) : null,
    computers: showComputersSlot ? (
      <SandboxImagePill
        projectId={projectId}
        value={value.stack.computerEnvironmentId}
        onChange={(computerEnvironmentId) =>
          patchStack({ computerEnvironmentId })
        }
        disabled={slotsDisabled}
        testId={testId("sandbox-image")}
      />
    ) : null,
  };

  return (
    <div className={cn("space-y-3", layout === "grid" && "@container", className)}>
      <div
        className={
          layout === "grid"
            ? "grid min-w-0 gap-2.5 @min-[19rem]:grid-cols-2 @min-[40rem]:grid-cols-[repeat(auto-fit,minmax(10rem,1fr))] @min-[40rem]:has-[[data-slot=skills]]:has-[[data-slot=models]]:grid-cols-[minmax(0,1.12fr)_minmax(0,0.75fr)_minmax(0,1.31fr)_minmax(0,1.25fr)]"
            : "flex min-w-0 flex-wrap items-center gap-2"
        }
        data-testid={testId("lego-strip")}
      >
        {(layout === "grid" ? slots : STRIP_ORDER).map((slot) => {
          const control = slotControls[slot];
          if (!control) return null;
          return layout === "grid" ? (
            <div key={slot} data-slot={slot} className="min-w-0 space-y-1.5">
              <span className="block text-xs font-medium text-foreground dark:text-muted-foreground">
                {GRID_SLOT_LABELS[slot]}
              </span>
              <div className="min-w-0 [&_button]:max-w-full dark:[&_button[data-state=closed]]:bg-muted/30">
                {control}
              </div>
            </div>
          ) : (
            <Fragment key={slot}>{control}</Fragment>
          );
        })}
      </div>

      {/* Only when the caller asked for the environment slot: a surface that
          omitted it is already disabling everything and saying its own version
          of this, and naming that control would then point at something the
          user cannot reach. Gated on the REQUEST, not on `showEnvironmentsSlot`
          — folding in `environmentsEnabled` would leave a viewer without the
          environments flag staring at a fully greyed-out strip with nothing
          explaining why. */}
      {stackEditBlock && !disabled && environmentsSlotRequested && !canReplaceSavedSetup ? (
        <p
          className="text-[11px] text-muted-foreground"
          data-testid={testId("collapse-hint")}
        >
          {stackEditBlock === "pins"
            ? "This selection pins plugin versions, which this strip can't carry — editing the stack would run without them. Change the environment selection instead."
            : stackEditBlock === "models"
            ? "This selection pins a model override, which this strip can't carry — editing the stack would run the client default instead. Change the environment selection instead."
            : "These environments don't share one setup — they differ by client or by their server group, skills or image — so editing the stack would change what some of them run. Change the environment selection instead."}
        </p>
      ) : null}
      {stackEditBlock && !disabled && onReplaceSavedSetup ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p
            className="text-xs text-muted-foreground"
            data-testid={testId("collapse-hint")}
          >
            {stackEditBlock === "missing"
              ? "A saved environment is no longer available. Edit the setup to pick its replacements."
              : stackEditBlock === "pins"
                ? "Editing this setup removes its pinned plugin versions."
                : stackEditBlock === "models"
                  ? "Editing this setup uses the client’s default model."
                  : "Editing this setup applies one configuration across its clients."}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onReplaceSavedSetup}
          >
            Edit setup
          </Button>
        </div>
      ) : null}
      {modelsEnabled &&
      slots.includes("models") &&
      showTargetCount &&
      !disabled ? (
        <p
          className="text-[11px] text-muted-foreground"
          data-testid={testId("target-count")}
        >
          {targetCount}
          {Number.isFinite(maxTargets) ? ` of ${maxTargets}` : ""} targets
        </p>
      ) : null}
    </div>
  );
}
