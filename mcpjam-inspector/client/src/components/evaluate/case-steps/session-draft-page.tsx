/**
 * A case proposed from a recorded session (`draft:session`), behind
 * `eval-recorded-cases`: the steps on the left, the recorded session beside
 * them where the layout allows it. Proposed checks are saved unless removed;
 * Save case creates the case in the suite picked beside it, or updates the
 * saved case a recording was made in.
 */
import { useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { Loader2 } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { Label } from "@mcpjam/design-system/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@mcpjam/design-system/select";
import { ShareUsageThreadDetail } from "@/components/connection/share-usage/ShareUsageThreadDetail";
import { draftTestCaseId } from "@/components/evals/draft-test-case";
import type { EvalSuiteOverviewEntry } from "@/components/evals/types";
import { ErrorBoundary } from "@/components/ui/error-boundary";
import { useActorCanQuery } from "@/hooks/use-actor-can-query";
import { isCiOwnedSuite } from "@/lib/evals/is-ci-owned-suite";
import { CaseWorkspaceLayout } from "../case-workspace/case-workspace-layout";
import { PreflightNotice } from "../preflight-notice";
import { CaseStepsEditor } from "./case-steps-editor";
import { NewCaseHeader } from "./case-steps-header";
import type { CaseStepsPageProps } from "./case-steps-page";
import { caseStepsSuiteFacts } from "./case-steps-suite";
import {
  clearSessionCaseDraft,
  setSessionCaseDraft,
  useSessionCaseDraft,
  type SessionCaseDraft,
} from "./session-draft-store";
import { useCaseStepsDraft } from "./use-case-steps-draft";
import { useCaseTools } from "./use-case-tools";

const ORIGIN = {
  chat: { built: "Built from your chat.", from: "From your chat" },
  recording: { built: "Built from your recording.", from: "Your recording" },
  session: { built: "Built from a saved chat.", from: "From a saved chat" },
} as const;

type Props = Pick<
  CaseStepsPageProps,
  "suiteId" | "projectId" | "readOnly" | "projectServers" | "navigation"
>;

function Gone({ message, onOpen }: { message: string; onOpen: () => void }) {
  return (
    <div className="mx-auto max-w-4xl px-6 py-10 text-sm text-muted-foreground">
      <p>{message}</p>
      <Button variant="link" className="h-auto px-0" onClick={onOpen}>
        Open test cases
      </Button>
    </div>
  );
}

export function SessionDraftPage(props: Props) {
  const session = useSessionCaseDraft();
  if (session) {
    return (
      <SessionDraftEditor
        key={JSON.stringify([session.sessionId, session.promptIndex, session.testCaseId])}
        {...props}
        session={session}
      />
    );
  }
  return (
    <Gone
      message="This draft is no longer open. Save the chat as a test case again to start over."
      onOpen={() => props.navigation.toSuiteOverview(props.suiteId, "test-cases")}
    />
  );
}

function SessionDraftEditor({
  suiteId,
  projectId,
  readOnly,
  projectServers,
  navigation,
  session,
}: Props & { session: SessionCaseDraft }) {
  const data = useCaseStepsDraft({
    suiteId,
    testCaseId: session.testCaseId ?? null,
    seed: session.draft,
    source: {
      chatSessionId: session.sessionId,
      ...(session.promptIndex !== undefined ? { promptIndex: session.promptIndex } : {}),
    },
  });
  const tools = useCaseTools(projectId, data.suite);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const overview = useQuery(
    "testSuites:getTestSuitesOverview" as never,
    useActorCanQuery() ? ({ projectId: session.projectId } as never) : "skip",
  ) as EvalSuiteOverviewEntry[] | undefined;
  const { draft, card, suite } = data;
  const proposed = useMemo(
    () => new Set(session.proposed.filter((id) => draft?.steps.some((step) => step.id === id))),
    [session.proposed, draft],
  );
  const openTestCases = () => navigation.toSuiteOverview(suiteId, "test-cases");
  if (data.status === "missing") {
    return (
      <Gone
        message="This suite no longer exists. Save the chat as a test case again to pick another."
        onOpen={openTestCases}
      />
    );
  }
  if (!draft || !card || !suite) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center" aria-busy="true">
        <Loader2 className="h-6 w-6 animate-spin text-primary" aria-label="Loading test case" />
      </div>
    );
  }

  const save = async () => {
    const result = await data.save();
    const savedId = result.testCaseId ?? session.testCaseId;
    if (!result.ok || !savedId || !clearSessionCaseDraft(session)) return;
    navigation.toTestEdit(suiteId, savedId, { replace: true });
  };
  // Leaving for suite settings unmounts the editor, so the edits are stored
  // first and the draft opens with them on the way back.
  const toSuiteSettings = (tab?: "evaluators") => {
    if (data.isSaveInFlight()) return;
    setSessionCaseDraft({ ...session, draft });
    navigation.toSuiteEdit(suiteId, undefined, tab);
  };
  // The draft, edits included, goes with the author to the other suite.
  const moveToSuite = (nextSuiteId: string) => {
    setSessionCaseDraft({ ...session, suiteId: nextSuiteId, draft });
    navigation.toTestEdit(nextSuiteId, draftTestCaseId("session"), { replace: true });
  };
  const suites = (overview ?? []).map((entry) => entry.suite).filter((item) => !isCiOwnedSuite(item));
  const missing = session.serverNames.filter((name) => !suite.environment.servers.includes(name));
  const locked = readOnly || data.readOnly;
  const count = proposed.size;
  const origin = ORIGIN[session.origin];

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="session-draft-page">
      <NewCaseHeader
        title={draft.title}
        saving={data.saving}
        lockedReason={locked ? "This suite is read-only. Pick another suite to save this case." : null}
        onTitleChange={(title) => data.setDraft((current) => ({ ...current, title }))}
        onSave={() => void save()}
      >
        <span className="text-xs tabular-nums text-muted-foreground">
          {count === 0 ? "No proposed checks" : `${count} proposed ${count === 1 ? "check" : "checks"}`}
        </span>
        {/* A saved case stays in its suite. */}
        {session.testCaseId ? null : (
          <>
            <Label htmlFor="session-draft-suite" className="text-xs text-muted-foreground">
              Suite
            </Label>
            <Select value={suiteId} onValueChange={moveToSuite} disabled={data.saving}>
              <SelectTrigger id="session-draft-suite" className="h-8 w-44 text-sm">
                <SelectValue placeholder={suite.name} />
              </SelectTrigger>
              <SelectContent>
                {suites.map((item) => (
                  <SelectItem key={item._id} value={item._id}>
                    {item.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </>
        )}
      </NewCaseHeader>
      <CaseWorkspaceLayout
        left={
          <>
            <p className="text-sm text-muted-foreground">
              {`${origin.built} ${
                count > 0
                  ? "Proposed checks pass on this run and are saved with the case unless you remove them."
                  : "Add an assertion to say what this case checks."
              }`}
            </p>
            {session.notes.map((note) => (
              <PreflightNotice key={note}>
                <p className="text-foreground">{note}</p>
              </PreflightNotice>
            ))}
            {missing.length > 0 ? (
              <PreflightNotice
                action={
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 bg-background text-xs"
                    disabled={data.saving}
                    onClick={() => toSuiteSettings()}
                  >
                    Suite settings
                  </Button>
                }
              >
                <p className="text-foreground">
                  {`${suite.name} doesn't include ${missing.join(", ")}. Add ${missing.length === 1 ? "it" : "them"} in suite settings before you run this case, or pick another suite.`}
                </p>
              </PreflightNotice>
            ) : null}
            <CaseStepsEditor
              draft={draft}
              onDraftChange={data.setDraft}
              card={card}
              suite={caseStepsSuiteFacts(suite, data.capabilities)}
              availableTools={tools}
              projectServers={projectServers}
              readOnly={locked || data.saving}
              openKey={openKey}
              onOpenKeyChange={setOpenKey}
              onOpenSuiteSettings={() => toSuiteSettings("evaluators")}
              suiteSettingsDisabled={data.saving}
              onDraftValidityChange={data.setInvalidField}
              proposed={proposed}
            />
          </>
        }
        header={
          <header className="flex min-h-11 shrink-0 items-center gap-2 border-b border-border/60 px-3 py-1.5">
            <span className="text-xs font-medium">Recorded run</span>
            <span className="truncate text-[11px] text-muted-foreground">
              {origin.from}
            </span>
          </header>
        }
        evidence={
          <ErrorBoundary
            name="session-draft-recording"
            fallback={
              <p className="p-4 text-sm text-muted-foreground">
                Couldn't show the chat. You can still edit and save the draft.
              </p>
            }
          >
            <ShareUsageThreadDetail threadId={session.sessionId} hideHeader fallbackHostStyle="mcpjam" />
          </ErrorBoundary>
        }
      />
    </div>
  );
}
