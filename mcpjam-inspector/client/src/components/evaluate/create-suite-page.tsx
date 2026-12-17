/**
 * Full-page create-suite flow at `/evals/create`.
 *
 * Replaces the old CreateSuiteDialog modal. Mutation, payload, and post-create
 * navigation stay with the caller; this page owns chrome, prefill, and the
 * shared environment lego strip.
 */
import { useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { useConvexAuth, useMutation } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { Label } from "@mcpjam/design-system/label";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@mcpjam/design-system/breadcrumb";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@mcpjam/design-system/tooltip";
import {
  useProjectServerAttachments,
  useProjectServers,
} from "@/hooks/useViews";
import { deriveServerGroupName } from "@/components/hosts/server-group-name";
import {
  findSoloGroup,
  groupDeletedServerReason,
} from "@/components/hosts/server-picker-model";
import { useHostList } from "@/hooks/useClients";
import { usePreviewedHostId } from "@/hooks/use-previewed-client-id";
import {
  EnvironmentComposer,
  type ComposerSlot,
} from "@/components/environment-composer/environment-composer";
import {
  composerHasTarget,
  emptyModelSelection,
  emptyComposerState,
  type EnvironmentComposerState,
  type ModelSelection,
} from "@/components/environment-composer/environment-stack";
import { useComposerResolver } from "@/components/environment-composer/use-composer-resolver";
import {
  clientNameResolver,
  describeSkippedModelCells,
} from "@/components/environment-composer/resolve-stacks";
import { MAX_SUITE_ENVIRONMENTS } from "@/components/project-environments/environment-picker";
import { useEvalComposeCapable } from "@/components/environment-composer/use-eval-compose-capable";
import { useProjectEnvironments } from "@/hooks/useProjectEnvironments";
import { useAvailableModels } from "@/hooks/use-available-models";
import { useEnvironmentCapabilities } from "@/hooks/use-environment-capabilities";
import { RequiredMark } from "@/components/shared/required-mark";
import { toast } from "@/lib/toast";
import { EvalTargetMatrix } from "./eval-target-matrix";
import type { HostAttachmentDraft } from "../evals/client-attachments-editor";
import { SuiteSkillsField } from "../evals/suite-skills-field";
import type { SuiteSkillsEdit } from "../evals/suite-skills";
import {
  nextUnusedSuiteName,
  pickServerAttachmentIdForServer,
  seedCreateSuiteName,
} from "./create-suite-prefill";

export type CreateSuitePayload = {
  name: string;
  /**
   * Hosts the suite runs against. Each attachment fans out into its own
   * run on "Run all hosts" — the host's snapshotted config is the source
   * of truth for model, system prompt, temperature, and servers. There is
   * no longer a suite-level flat server list or model override.
   */
  hostAttachments?: HostAttachmentDraft[];
  /** Standalone server attachment shared across all runs of this suite. */
  serverAttachmentId?: string;
  /**
   * Resolved environments, when the page composed them. Present ⇒ the suite
   * should be born in environment mode, which the caller does in a second call
   * (`createTestSuite` does not accept environments). The legacy fields above
   * are still sent alongside, so a failure between the two calls leaves a suite
   * that knows its clients rather than an empty skeleton.
   */
  environmentIds?: string[];
};

const CREATE_SERVER_ATTACHMENT = makeFunctionReference<
  "mutation",
  { projectId: string; name: string; serverIds: string[] },
  { _id: string }
>("serverAttachments:createServerAttachment");

/** Servers as its own required field — one pill, matching the evals mock. */
export const EVALS_CREATE_SERVER_SLOTS: readonly ComposerSlot[] = ["servers"];

type CreateSuitePageProps = {
  onCancel: () => void;
  onSubmit: (payload: CreateSuitePayload) => Promise<void>;
  hostsEnabled?: boolean;
  projectId?: string | null;
  /**
   * Name prefill applied on mount (the agent's `ui_open_eval_suite_form`
   * prefill-over-commit path, and the empty-hero "start from this server"
   * cards). The user can still edit or clear it before submitting.
   */
  initialName?: string | null;
  /**
   * When set, select a server group that contains this project server
   * instead of defaulting to the first group. Used by the Evaluate empty
   * hero so "Create suite" on a server card opens already attached to it.
   * Name-only prefills (the agent command) leave this unset on purpose.
   */
  initialServerId?: string | null;
  recoveringCaseDraft?: boolean;
  /**
   * Suite names already in this project. Used only when `initialName` is
   * empty, to seed the next unused "Suite N".
   */
  existingSuiteNames?: readonly string[];
};

export function CreateSuitePage({
  onCancel,
  onSubmit,
  hostsEnabled = false,
  projectId = null,
  initialName = null,
  initialServerId = null,
  recoveringCaseDraft = false,
  existingSuiteNames = [],
}: CreateSuitePageProps) {
  const seededName = seedCreateSuiteName(initialName, existingSuiteNames);
  const numberedDefault = nextUnusedSuiteName(existingSuiteNames);
  const [name, setName] = useState(seededName);
  const nameEditedRef = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const [target, setTarget] =
    useState<EnvironmentComposerState>(emptyComposerState);
  const [pendingServerId, setPendingServerId] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<{
    name?: string;
    servers?: string;
    clients?: string;
  }>({});

  /**
   * Born in environment mode. A suite created legacy can be converted from the
   * header later, but starting there means the axes the page offers are the ones
   * its runs will actually read.
   *
   * Keyed on the CAPABILITY, not the named-environments flag: composing cells
   * is ungated launch-path substrate (see `useEvalComposeCapable`). While the
   * probe is in flight the composer renders disabled rather than the legacy
   * form, so the form does not change shape after mount.
   */
  const { capable: composeCapable, pending: composePending } =
    useEvalComposeCapable(projectId);
  const composeMode = composeCapable || composePending;
  const resolveTargets = useComposerResolver(projectId ?? "", {
    requireServerAttachment: true,
  });
  const composerEnvironments = useProjectEnvironments(
    composeMode ? projectId : null,
  );
  const capabilities = useEnvironmentCapabilities(projectId);
  // Every environment the page composes carries the same skills, so the
  // field edits them as one.
  const editSkills = (edit: SuiteSkillsEdit) =>
    setTarget((current) => {
      const change = edit(current.stack);
      return change
        ? {
            ...current,
            customized: true,
            stack: { ...current.stack, ...change },
          }
        : current;
    });

  const { isAuthenticated } = useConvexAuth();
  const shouldFetchDefaults = hostsEnabled && projectId !== null;
  const {
    serverAttachments,
    isLoading: attachmentsLoading,
    isBootstrapping: attachmentsBootstrapping,
  } = useProjectServerAttachments({
    isAuthenticated: isAuthenticated && shouldFetchDefaults,
    projectId: shouldFetchDefaults ? projectId : null,
  });
  const { servers: projectServers = [] } = useProjectServers({
    isAuthenticated: isAuthenticated && shouldFetchDefaults,
    projectId: shouldFetchDefaults ? projectId : null,
  });
  const createServerAttachment = useMutation(CREATE_SERVER_ATTACHMENT);
  const attachmentsKnown = !attachmentsLoading && !attachmentsBootstrapping;
  const pendingServer =
    target.stack.serverAttachmentId === null && pendingServerId !== null
      ? (projectServers.find((server) => server._id === pendingServerId) ??
        null)
      : null;
  const { hosts } = useHostList({
    isAuthenticated: isAuthenticated && shouldFetchDefaults,
    projectId: shouldFetchDefaults ? projectId : null,
  });
  const { availableModels } = useAvailableModels({ projectId });
  const [previewedHostId] = usePreviewedHostId(
    shouldFetchDefaults ? projectId : null,
  );

  useEffect(() => {
    if (nameEditedRef.current) return;
    if (initialName?.trim()) {
      setName(initialName);
      return;
    }
    setName(seededName);
  }, [initialName, seededName]);

  const appliedInitialServerRef = useRef(false);
  useEffect(() => {
    if (!initialServerId || !shouldFetchDefaults) return;
    if (appliedInitialServerRef.current) return;
    const match = pickServerAttachmentIdForServer(
      serverAttachments,
      initialServerId,
    );
    if (match) {
      appliedInitialServerRef.current = true;
      setPendingServerId(null);
      setFieldErrors((prev) =>
        prev.servers ? { ...prev, servers: undefined } : prev,
      );
      setTarget((current) => ({
        ...current,
        stack: { ...current.stack, serverAttachmentId: match },
        customized: true,
      }));
      return;
    }
    if (!attachmentsKnown) return;
    const server = projectServers.find((s) => s._id === initialServerId);
    if (!server) return;
    appliedInitialServerRef.current = true;
    setPendingServerId(server._id);
    setFieldErrors((prev) =>
      prev.servers ? { ...prev, servers: undefined } : prev,
    );
  }, [
    initialServerId,
    shouldFetchDefaults,
    serverAttachments,
    attachmentsKnown,
    projectServers,
  ]);

  const seededServerRef = useRef(false);
  useEffect(() => {
    if (!shouldFetchDefaults) return;
    if (initialServerId) return;
    if (target.stack.serverAttachmentId !== null || pendingServerId !== null) {
      seededServerRef.current = true;
      return;
    }
    if (seededServerRef.current) return;
    const firstHealthy = serverAttachments.find(
      (attachment) => !groupDeletedServerReason(attachment),
    );
    if (firstHealthy) {
      seededServerRef.current = true;
      setFieldErrors((prev) =>
        prev.servers ? { ...prev, servers: undefined } : prev,
      );
      setTarget((current) =>
        current.stack.serverAttachmentId !== null
          ? current
          : {
              ...current,
              stack: {
                ...current.stack,
                serverAttachmentId: firstHealthy._id,
              },
              customized: true,
            },
      );
      return;
    }
    if (!attachmentsKnown || projectServers.length === 0) return;
    seededServerRef.current = true;
    setPendingServerId(projectServers[0]._id);
    setFieldErrors((prev) =>
      prev.servers ? { ...prev, servers: undefined } : prev,
    );
  }, [
    shouldFetchDefaults,
    initialServerId,
    serverAttachments,
    attachmentsKnown,
    projectServers,
    target.stack.serverAttachmentId,
    pendingServerId,
  ]);

  const seededHostRef = useRef(false);
  useEffect(() => {
    if (!shouldFetchDefaults) return;
    if (hosts.length === 0) return;
    if (target.stack.hostIds.length > 0 || target.environmentIds.length > 0) {
      seededHostRef.current = true;
      return;
    }
    if (seededHostRef.current) return;
    const preferred =
      hosts.find((h) => h.hostId === previewedHostId) ?? hosts[0];
    seededHostRef.current = true;
    setTarget((current) =>
      current.stack.hostIds.length > 0 || current.environmentIds.length > 0
        ? current
        : {
            ...current,
            stack: { ...current.stack, hostIds: [preferred.hostId] },
            customized: true,
          },
    );
  }, [
    shouldFetchDefaults,
    hosts,
    previewedHostId,
    target.stack.hostIds.length,
    target.environmentIds.length,
  ]);

  // NO model seeding. The stack's model axis defaults to
  // `includeClientDefaults: true` — one inherit cell per client, which IS
  // "run the client's own model". Writing the previewed host's `modelId` in as
  // an EXPLICIT pick would look identical on screen and resolve differently:
  // the environment fingerprint treats explicit-equals-default as its own row,
  // so seeding here would mint a duplicate ad-hoc environment for every suite
  // created from this page. The user opts into an override via the models pill.

  const attachmentsRequired = hostsEnabled && projectId !== null;
  const composeHasTarget = composerHasTarget(target);
  const selectedAttachment = target.stack.serverAttachmentId
    ? serverAttachments.find((a) => a._id === target.stack.serverAttachmentId)
    : undefined;
  const selectedAttachmentDeletedReason = selectedAttachment
    ? groupDeletedServerReason(selectedAttachment)
    : undefined;
  const hasServer =
    (target.stack.serverAttachmentId !== null &&
      !selectedAttachmentDeletedReason) ||
    pendingServer !== null;
  const composerReady = !composeMode || composerEnvironments !== undefined;
  const loadingTooltip =
    !composerReady && !isSaving ? "Loading this project's clients…" : null;

  const handleTargetChange = (next: EnvironmentComposerState) => {
    if (next.stack.serverAttachmentId !== null) {
      setPendingServerId(null);
      setFieldErrors((prev) =>
        prev.servers ? { ...prev, servers: undefined } : prev,
      );
    }
    setTarget(next);
  };

  const handleHostsChange = (hostIds: string[]) => {
    if (hostIds.length > 0) {
      setFieldErrors((prev) =>
        prev.clients ? { ...prev, clients: undefined } : prev,
      );
    }
    setTarget((current) => {
      const modelSelectionsByHost = Object.fromEntries(
        hostIds.map((hostId) => {
          const inherited =
            current.stack.modelSelectionsByHost?.[hostId] ??
            current.stack.modelSelection ??
            emptyModelSelection();
          return [
            hostId,
            {
              includeClientDefaults: inherited.includeClientDefaults,
              explicitTargets: [...inherited.explicitTargets],
            },
          ];
        }),
      );
      return {
        ...current,
        customized: true,
        stack: {
          ...current.stack,
          hostIds,
          modelSelectionsByHost:
            hostIds.length > 0 ? modelSelectionsByHost : undefined,
        },
      };
    });
  };

  const handleModelSelectionChange = (
    hostId: string,
    modelSelection: ModelSelection,
  ) => {
    setTarget((current) => ({
      ...current,
      customized: true,
      stack: {
        ...current.stack,
        modelSelectionsByHost: {
          ...current.stack.modelSelectionsByHost,
          [hostId]: modelSelection,
        },
      },
    }));
  };

  const handleSubmit = async () => {
    if (isSaving || !composerReady) {
      return;
    }

    const nextErrors: { name?: string; servers?: string; clients?: string } =
      {};
    if (name.trim().length === 0) {
      nextErrors.name = "Add a suite name.";
    }
    if (attachmentsRequired && selectedAttachmentDeletedReason) {
      nextErrors.servers = `${selectedAttachmentDeletedReason} Pick another server or group.`;
    } else if (attachmentsRequired && !hasServer) {
      nextErrors.servers = "Pick a server or group.";
    }
    if (
      attachmentsRequired &&
      (composeMode ? !composeHasTarget : target.stack.hostIds.length === 0)
    ) {
      nextErrors.clients = "Choose a client.";
    }
    if (nextErrors.name || nextErrors.servers || nextErrors.clients) {
      setFieldErrors(nextErrors);
      return;
    }
    setFieldErrors({});

    setIsSaving(true);
    let effectiveTarget = target;
    if (
      effectiveTarget.stack.serverAttachmentId === null &&
      pendingServer !== null &&
      projectId !== null
    ) {
      const existing = findSoloGroup(serverAttachments, pendingServer._id);
      let attachmentId = existing?._id ?? null;
      if (!attachmentId) {
        try {
          const created = await createServerAttachment({
            projectId,
            name: deriveServerGroupName(
              [pendingServer.name],
              serverAttachments.map((a) => a.name ?? ""),
            ),
            serverIds: [pendingServer._id],
          });
          attachmentId = created._id;
        } catch (err) {
          toast.error(
            err instanceof Error
              ? err.message
              : `Couldn't attach ${pendingServer.name}. Try again, or pick a server from the menu.`,
          );
          setIsSaving(false);
          return;
        }
      }
      effectiveTarget = {
        ...effectiveTarget,
        customized: true,
        stack: {
          ...effectiveTarget.stack,
          serverAttachmentId: attachmentId,
        },
      };
      setTarget(effectiveTarget);
      setPendingServerId(null);
    }

    let payload: CreateSuitePayload;
    if (composeMode) {
      try {
        const resolved = await resolveTargets({
          state: effectiveTarget,
          liveEnvironments: composerEnvironments ?? [],
          max: MAX_SUITE_ENVIRONMENTS,
        });
        const skippedSummary = describeSkippedModelCells(
          resolved.skipped,
          clientNameResolver(hosts),
        );
        if (skippedSummary) toast.warning(skippedSummary);
        const fallbackHostIds = [
          ...new Set(resolved.environments.map((env) => env.hostId)),
        ];
        const resolvedGroups = new Set(
          resolved.environments.map((env) => env.serverAttachmentId ?? null),
        );
        const fallbackServerAttachmentId =
          resolvedGroups.size === 1
            ? ([...resolvedGroups][0] ?? undefined)
            : undefined;
        payload = {
          name: name.trim(),
          environmentIds: resolved.environmentIds,
          ...(fallbackHostIds.length > 0
            ? {
                hostAttachments: fallbackHostIds.map((namedHostId) => ({
                  namedHostId,
                  enabledOptionalServerIds: [],
                })),
              }
            : {}),
          ...(fallbackServerAttachmentId
            ? { serverAttachmentId: fallbackServerAttachmentId }
            : {}),
        };
      } catch (err) {
        toast.error(
          err instanceof Error
            ? err.message
            : "Could not resolve where this suite runs.",
        );
        setIsSaving(false);
        return;
      }
    } else {
      payload = {
        name: name.trim(),
        ...(effectiveTarget.stack.hostIds.length > 0
          ? {
              // Empty, like every other creation path. `initialServerId` is the
              // server whose empty-hero card started this flow; it seeds the
              // composer's server group above and is never cleared when the
              // user picks a different one, so pinning it here would attach a
              // server the user has since navigated away from.
              hostAttachments: effectiveTarget.stack.hostIds.map(
                (namedHostId) => ({
                  namedHostId,
                  enabledOptionalServerIds: [],
                }),
              ),
            }
          : {}),
        ...(effectiveTarget.stack.serverAttachmentId
          ? { serverAttachmentId: effectiveTarget.stack.serverAttachmentId }
          : {}),
      };
    }

    try {
      await onSubmit(payload);
    } catch {
      // onSubmit surfaces its own error toast; keep the page open so the
      // user can retry, but don't propagate as an unhandled rejection.
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-testid="create-suite-page"
    >
      <div className="shrink-0 border-b border-border/60 bg-muted/15 px-4 py-2.5 sm:px-6">
        <Breadcrumb className="min-w-0">
          <BreadcrumbList className="min-w-0 flex-nowrap">
            <BreadcrumbItem>
              <BreadcrumbLink asChild>
                <button
                  type="button"
                  className="inline-flex border-0 bg-transparent p-0 font-medium text-muted-foreground hover:text-foreground"
                  onClick={onCancel}
                >
                  Evaluate
                </button>
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem>
              <BreadcrumbPage className="font-semibold">
                New suite
              </BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto bg-background">
        <div
          className="mx-auto flex max-w-2xl flex-col gap-8 px-6 py-8 sm:px-8"
          data-tour-anchor="create-suite-form"
        >
          <div className="space-y-2">
            <h1 className="text-2xl font-semibold tracking-[-0.02em] text-foreground">
              Create a new eval suite
            </h1>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {recoveringCaseDraft
                ? "Couldn't reopen this case draft. Create a suite to generate new cases."
                : "Set up the client you will be evaluating."}
            </p>
          </div>

          <div className="space-y-6">
            <div className="space-y-2">
              <Label htmlFor="create-suite-name">
                Suite name <RequiredMark />
              </Label>
              <Input
                id="create-suite-name"
                data-testid="create-suite-name"
                aria-required
                aria-invalid={Boolean(fieldErrors.name)}
                aria-describedby={
                  fieldErrors.name ? "create-suite-name-error" : undefined
                }
                value={name}
                onChange={(event) => {
                  nameEditedRef.current = true;
                  setName(event.target.value);
                  setFieldErrors((prev) =>
                    prev.name ? { ...prev, name: undefined } : prev,
                  );
                }}
                placeholder={numberedDefault}
                disabled={isSaving}
              />
              {fieldErrors.name ? (
                <p
                  id="create-suite-name-error"
                  role="alert"
                  className="text-xs text-destructive"
                >
                  {fieldErrors.name}
                </p>
              ) : null}
            </div>

            {hostsEnabled && projectId ? (
              <>
                <div className="space-y-2">
                  <Label>
                    Servers <RequiredMark />
                  </Label>
                  <EnvironmentComposer
                    projectId={projectId}
                    environments={composerEnvironments ?? []}
                    value={target}
                    onChange={handleTargetChange}
                    maxTargets={MAX_SUITE_ENVIRONMENTS}
                    disabled={isSaving}
                    testIdPrefix="create-suite-servers"
                    slots={EVALS_CREATE_SERVER_SLOTS}
                    // Not the composer's "Servers · client default": the
                    // server is REQUIRED here (`serverOptional={false}`), so
                    // there is no client default to fall back to.
                    emptyServerLabel="Pick a server or group"
                    serverOptional={false}
                    environmentsVocabulary="client"
                    pendingServer={
                      pendingServer
                        ? { id: pendingServer._id, name: pendingServer.name }
                        : null
                    }
                    serverInvalid={Boolean(fieldErrors.servers)}
                    serverDescribedBy={
                      fieldErrors.servers
                        ? "create-suite-servers-error"
                        : undefined
                    }
                  />
                  {fieldErrors.servers ? (
                    <p
                      id="create-suite-servers-error"
                      role="alert"
                      className="text-xs text-destructive"
                    >
                      {fieldErrors.servers}
                    </p>
                  ) : null}
                </div>

                {composeMode ? (
                  <SuiteSkillsField
                    projectId={projectId}
                    environments={[target.stack]}
                    disabled={isSaving}
                    editable
                    labelAbove
                    allowEvalServerSkills={target.stack.hostIds.length > 0 &&
                      target.stack.hostIds.every((id) => hosts.find((host) => host.hostId === id)?.runtime === null)}
                    scopeOffered={
                      capabilities?.allSharedLibrarySkillScope === true
                    }
                    onEdit={editSkills}
                  />
                ) : null}

                <div className="space-y-2">
                  <EvalTargetMatrix
                    hostIds={target.stack.hostIds}
                    hosts={hosts}
                    modelSelection={target.stack.modelSelection}
                    modelSelectionsByHost={target.stack.modelSelectionsByHost}
                    availableModels={availableModels}
                    maxTargets={MAX_SUITE_ENVIRONMENTS}
                    projectId={projectId}
                    disabled={isSaving}
                    modelsEditable={composeCapable}
                    onHostsChange={handleHostsChange}
                    onModelSelectionChange={handleModelSelectionChange}
                    onRemoveClient={(hostId) =>
                      handleHostsChange(
                        target.stack.hostIds.filter((id) => id !== hostId),
                      )
                    }
                  />
                  {fieldErrors.clients ? (
                    <p
                      id="create-suite-clients-error"
                      role="alert"
                      className="text-xs text-destructive"
                    >
                      {fieldErrors.clients}
                    </p>
                  ) : null}
                </div>
              </>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/40 pt-4">
            <Button
              type="button"
              variant="ghost"
              onClick={onCancel}
              disabled={isSaving}
              data-testid="create-suite-cancel"
            >
              Cancel
            </Button>
            <Tooltip>
              <TooltipTrigger asChild>
                <span tabIndex={loadingTooltip ? 0 : -1}>
                  <Button
                    type="button"
                    onClick={() => void handleSubmit()}
                    disabled={isSaving || !composerReady}
                    data-testid="create-suite-continue"
                  >
                    {isSaving ? (
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                    ) : null}
                    Continue
                  </Button>
                </span>
              </TooltipTrigger>
              {loadingTooltip ? (
                <TooltipContent side="top">
                  <p className="text-xs">{loadingTooltip}</p>
                </TooltipContent>
              ) : null}
            </Tooltip>
          </div>
        </div>
      </div>
    </div>
  );
}
