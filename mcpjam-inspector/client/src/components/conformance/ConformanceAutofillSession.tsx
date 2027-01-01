import { useCallback, useContext, useState, type ReactNode } from "react";
import { editedInputs } from "./autofill-inputs";
import { useShownSelectionRef } from "@/hooks/use-shown-selection-ref";
import { useSingleFlight } from "@/hooks/use-single-flight";
import { Loader2, Sparkles } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@mcpjam/design-system/alert-dialog";
import { GuestSignInButton } from "@/components/auth/GuestSignInMessage";
import type { ServerWithName } from "@/hooks/use-app-state";
import { useHostedOAuthConnections } from "@/hooks/use-hosted-oauth-connections";
import { isHostedMode } from "@/lib/apis/mode-client";
import { connectionLabel } from "@/shared/oauth-connections";
import { conformanceTargetKey } from "@/hooks/use-conformance-run-version";
import {
  autofillConformance,
  decideConformanceAutofill,
  saveConformanceCorrections,
} from "@/lib/apis/conformance-autofill";
import type { ConformanceAutofillPreview } from "@/shared/conformance-autofill-preview";
import type {
  ConformanceProbes,
  ConformanceSelection,
  EventsConformanceInput,
  ProtocolVersionPin,
} from "@/shared/conformance-settings";
import { AutofillProject, AutofillSummary } from "./ConformanceAutofill";

interface Options {
  server?: ServerWithName;
  version: ProtocolVersionPin;
  selection: ConformanceSelection;
  probes: ConformanceProbes;
  suites: string[];
  events?: () => {
    snapshot: (omitDefaults: boolean) => {
      checkIds: string[];
      input: EventsConformanceInput;
    };
    applyAutofill: (input?: EventsConformanceInput) => void;
    discardAutofill: () => void;
  } | null;
  children: (autofill: AutofillView) => ReactNode;
  disabled?: boolean;
  canRun?: boolean;
  hasRunnableChecks?: (selection: ConformanceSelection) => boolean;
  onRun?: (plan: ConformanceAutofillPreview) => Promise<void>;
}

type Account = {
  connectionId?: string;
  label?: string;
  loading?: boolean;
  omitDefaults: boolean;
};

export type AutofillView = ReturnType<typeof useAutofillDraft>;

export function AutofillSession(options: Options) {
  const project = useContext(AutofillProject);
  const { server, version } = options;
  const serverId = server && project?.serversByName.get(server.name);
  const key = JSON.stringify([
    project?.projectId,
    project?.member,
    serverId,
    server && conformanceTargetKey(server),
    server?.lastConnectionTime,
    server?.connectionStatus,
    version,
  ]);
  return project?.member && serverId && isHostedMode() ? (
    <HostedAccount
      key={key}
      projectId={project.projectId}
      serverId={serverId}
      options={options}
    />
  ) : (
    <DraftSession key={project?.member ? key : undefined} options={options} />
  );
}

/** Follow the server default. A replacement also invalidates the previous account's edits. */
function HostedAccount({
  projectId,
  serverId,
  options,
}: {
  projectId: string;
  serverId: string;
  options: Options;
}) {
  const { connections, loaded, error } = useHostedOAuthConnections(
    projectId,
    serverId,
  );
  const selected = connections.find((item) => item.isDefault);
  const label =
    selected &&
    connectionLabel(selected, connections.indexOf(selected), {
      withoutEmail: true,
    });
  const current: Account = {
    connectionId: selected?.connectionId,
    label,
    loading: !loaded && !error,
    omitDefaults: Boolean(selected || error),
  };
  return (
    <DraftSession
      key={JSON.stringify([selected?.connectionId, selected?.authorizedAt])}
      options={options}
      current={current}
    />
  );
}

function DraftSession({
  options,
  current,
}: {
  options: Options;
  current?: Account;
}) {
  const draft = useAutofillDraft(options, current);
  return options.children(draft);
}

type Draft = {
  plan: ConformanceAutofillPreview;
  probes: ConformanceProbes;
};

type Action = "prepare" | "review" | "approve" | "save";

const failures: Record<Action, string> = {
  prepare: "Couldn't autofill inputs. Try again or enter them yourself.",
  review: "Couldn't verify the updated inputs. Try again or discard Autofill.",
  approve: "Couldn't approve this run. Review the inputs and try again.",
  save: "Couldn't save your inputs. Try again or discard Autofill.",
};

/**
 * Private inputs never enter either the shared settings autosave or the
 * server-name-only probe store. Changing connection drops the entire overlay.
 */
function useAutofillDraft(
  {
    server,
    version,
    selection,
    probes,
    suites,
    events,
    disabled,
    canRun,
    onRun,
    hasRunnableChecks,
  }: Options,
  current?: Account,
) {
  const project = useContext(AutofillProject);
  const serverId = server && project?.serversByName.get(server.name);
  const shown = useShownSelectionRef(selection);
  const [baseline] = useState(probes);
  const [draft, setOverlay] = useState<Draft>();
  const [action, setAction] = useState<Action>();
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState(false);
  const { run, cancel } = useSingleFlight();
  // React releases this controls ref on unmount, including a change of account.
  const controlsRef = useCallback(() => cancel, [cancel]);
  const discard = () => {
    cancel();
    events?.()?.discardAutofill();
    setOverlay(undefined);
    setAction(undefined);
    setOpen(false);
    setError(undefined);
  };
  const perform = (next: Action, fn: (signal: AbortSignal) => Promise<void>) =>
    run(async (signal) => {
      setAction(next);
      setError(undefined);
      try {
        await fn(signal);
      } catch {
        if (!signal.aborted) setError(failures[next]);
      } finally {
        if (!signal.aborted) setAction(undefined);
      }
    });

  const prepare = (review: boolean) =>
    perform(review ? "review" : "prepare", async (signal) => {
      if (!project?.member || !server || disabled) return;
      const omitDefaults =
        !draft &&
        !!(current?.omitDefaults || server.useOAuth || server.oauthTokens);
      const snapshot = events?.()?.snapshot(omitDefaults);
      // Only the live Events form may contribute its non-secret draft.
      const { eventsInput: _events, ...values } =
        draft?.probes ??
        (omitDefaults ? editedInputs(baseline, probes) : probes);
      const plan = await autofillConformance(
        {
          projectId: project.projectId,
          serverId,
          serverName: server.name,
          version,
          selection: shown.current ?? {},
          suites,
          probes: snapshot
            ? { ...values, eventsInput: snapshot.input }
            : values,
          eventCheckIds: snapshot?.checkIds,
          connectionId: current?.connectionId ?? draft?.plan.connectionId,
          previousPlanId: review ? draft?.plan.planId : undefined,
        },
        signal,
      );
      if (signal.aborted) return;
      if (
        plan.projectId !== project.projectId ||
        plan.serverName !== server.name ||
        (plan.serverId && plan.serverId !== serverId) ||
        (current?.connectionId && current.connectionId !== plan.connectionId) ||
        (draft && plan.connectionId !== draft.plan.connectionId) ||
        plan.status !== "pending" ||
        plan.expiresAt <= Date.now()
      )
        throw new Error();
      events?.()?.applyAutofill(plan.probes.eventsInput);
      setOverlay({ plan, probes: plan.probes });
      setOpen(Boolean(onRun));
    });

  const runnable =
    !draft || !hasRunnableChecks || hasRunnableChecks(draft.plan.selection);
  const approve = () =>
    perform("approve", async (signal) => {
      if (!draft || !onRun || !canRun || !runnable || disabled) return;
      if (draft.plan.expiresAt <= Date.now()) throw new Error();
      const result = await decideConformanceAutofill(draft.plan, true, signal);
      if (signal.aborted) return;
      if (!result.ok) throw new Error();
      setOpen(false);
      await onRun(draft.plan);
    });

  const saveAndBack = (back: () => void) => {
    if (!draft) return back();
    void perform("save", async (signal) => {
      const result = await saveConformanceCorrections(
        draft.plan,
        draft.probes,
        signal,
      );
      if (!result.ok) throw new Error();
      if (!signal.aborted) back();
    });
  };

  const busy = !!action;
  const alert = error && (
    <p className="text-sm text-destructive" role="alert">
      {error}
    </p>
  );
  const controls =
    !project || project.member === undefined ? null : !project.member ? (
      <GuestSignInButton
        location="conformance_autofill"
        size="sm"
        label="Sign in to autofill"
      />
    ) : (
      <>
        <div ref={controlsRef} className="flex flex-wrap items-center gap-2">
          {!draft && (
            <Button
              size="sm"
              variant="outline"
              disabled={
                current?.loading ||
                !suites.length ||
                busy ||
                disabled ||
                server?.connectionStatus !== "connected"
              }
              onClick={() => void prepare(false)}
            >
              {action === "prepare" ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Sparkles className="size-4" />
              )}
              {action === "prepare" ? "Filling inputs…" : "Autofill all"}
            </Button>
          )}
          {draft && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={discard}>
              Discard Autofill
            </Button>
          )}
          <span className="text-xs text-muted-foreground">
            {action === "review"
              ? "Checking your edits…"
              : action === "save"
                ? "Saving inputs…"
                : draft
                  ? onRun
                    ? "Review or edit these inputs before running."
                    : draft.plan.serverId
                      ? "Go back to save your edits privately."
                      : "These inputs won't be saved for this server."
                  : "AI picks tools and fills in missing values."}
          </span>
        </div>
        {!open && alert}
        {open && draft && (
          <AlertDialog open>
            <AlertDialogContent
              className="max-h-[90vh] overflow-y-auto"
              onEscapeKeyDown={() => {
                if (!busy) setOpen(false);
              }}
            >
              <AlertDialogHeader>
                <AlertDialogTitle>
                  Run checks on {draft.plan.serverName}
                  {current?.label ? ` with ${current.label}` : ""}?
                </AlertDialogTitle>
                <AlertDialogDescription>
                  {draft.plan.warning}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AutofillSummary plan={draft.plan} />
              {!runnable && (
                <p className="text-sm text-muted-foreground">
                  The selected checks still need inputs. Edit the inputs to
                  continue.
                </p>
              )}
              {alert}
              <AlertDialogFooter>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => setOpen(false)}
                >
                  Edit inputs
                </Button>
                <Button
                  disabled={busy || !canRun || !runnable || disabled}
                  onClick={() => void approve()}
                >
                  {action === "approve" ? "Starting…" : "Run selected checks"}
                </Button>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        )}
      </>
    );

  return {
    busy,
    controls,
    probes: draft?.probes ?? probes,
    privateChange: draft
      ? (next: ConformanceProbes) => setOverlay({ ...draft, probes: next })
      : undefined,
    review: draft ? () => void prepare(true) : undefined,
    saveAndBack,
  };
}
