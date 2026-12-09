import { useCallback, useRef, useState, type ReactNode } from "react";
import { Button } from "@mcpjam/design-system/button";
import { Badge } from "@mcpjam/design-system/badge";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@mcpjam/design-system/tabs";
import { editPublishingDraft } from "@mcpjam/sdk/browser";
import type {
  PlatformPublishingPackView,
  PlatformPublishingPackEdits,
} from "@mcpjam/sdk/platform";
import { readinessPlatformClient } from "@/lib/apis/directory-readiness-api";
import type { SubmissionScope } from "@/lib/apis/directory-submissions-api";
import { downloadPublishingPackFile } from "@/lib/apis/publishing-pack-files";
import { PackListingFields, PackCases } from "./PublishingPackFields";
import { PackEvidence, packStatus } from "./PublishingPackEvidence";
import { PackRevisions } from "./PublishingPackRevisions";
import { PublishingPackRun } from "./PublishingPackRun";
import { useBeforeUnload } from "react-router";
import { usePublishingPackQuery } from "./use-publishing-pack-query";
import { PackRehearsal } from "./PublishingPackRehearsal";

const errorText = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "Could not update the publishing pack. Try again.";

export function PublishingPackEditor({
  projectId,
  submissionId,
  directory,
  onClose,
  onImport,
  pluginVersionId,
  pluginError,
  reviewerSettings,
  flushAnswers,
  lastRunId,
}: SubmissionScope & {
  directory: "openai" | "claude";
  onClose: () => void;
  onImport?: () => void;
  lastRunId?: string;
  pluginVersionId?: string;
  pluginError?: string | null;
  reviewerSettings?: (prepare: () => Promise<boolean>) => ReactNode;
  flushAnswers: () => Promise<boolean>;
}) {
  const api = useState(readinessPlatformClient)[0];
  const [edits, setEdits] = useState<PlatformPublishingPackEdits>({});
  const [baseline, setBaseline] = useState<number>();
  const [epoch, reload] = useState(0);
  const [historyEpoch, refreshHistory] = useState(0);
  const [actionError, setError] = useState("");
  const [message, setMessage] = useState("");
  const [acting, setBusy] = useState(false);
  const [tab, setTab] = useState("listing");
  const [runId, setRunId] = useState<string>();
  const lock = useRef(false);
  const importVersion = useRef(pluginVersionId);
  const keys = useRef(new Map<number, string>());
  const scope = { projectId, submissionId };
  const readPack = useCallback(
    async (signal: AbortSignal) => {
      const current = await api.getPublishingPack(
        { projectId, submissionId },
        { signal },
      );
      signal.throwIfAborted();
      const next =
        !current.draft || importVersion.current !== pluginVersionId
          ? await api.generatePublishingPack(
              { projectId, submissionId, expectedRevision: current.revision },
              { signal },
            )
          : current;
      if (!signal.aborted) importVersion.current = pluginVersionId;
      return next;
    },
    [api, projectId, submissionId, pluginVersionId],
  );
  const query = usePublishingPackQuery(readPack, epoch);
  const view = query.data;
  const list = useCallback(
    (signal: AbortSignal) =>
      api.listPublishingPackRevisions({ projectId, submissionId }, { signal }),
    [api, projectId, submissionId],
  );
  const compare = useCallback(
    (signal: AbortSignal) =>
      api.comparePublishingPack(
        { projectId, submissionId, from: baseline },
        { signal },
      ),
    [api, projectId, submissionId, baseline],
  );
  const historyKey = `${view?.revision ?? ""}:${historyEpoch}`;
  const revisions = usePublishingPackQuery(view?.draft ? list : null, historyKey);
  const differences = usePublishingPackQuery(view?.draft ? compare : null, historyKey);
  const history = revisions.data;
  const comparison = differences.data;
  const busy = acting || query.loading;
  const error = actionError || query.error;
  const historyError = revisions.error || differences.error;
  const dirty = Object.keys(edits).length > 0;
  const draft = view?.draft ? editPublishingDraft(view.draft, edits) : null;
  if (draft && edits.approvedMediaIds) {
    draft.evidence = {
      ...draft.evidence,
      media: draft.evidence.media.map((item) => ({
        ...item,
        approved: edits.approvedMediaIds?.includes(item.id) === true,
      })),
    };
  }
  const currentRun = runId ?? lastRunId ?? draft?.evidence.reviewer?.runId;
  function updateBusy(value: boolean) {
    lock.current = value;
    if (query.active()) setBusy(value);
  }
  function accept(next: PlatformPublishingPackView) {
    if (!query.active()) return;
    query.replace(next);
    setEdits({});
  }

  useBeforeUnload(
    useCallback(
      (event: BeforeUnloadEvent) => {
        if (dirty) {
          event.preventDefault();
          event.returnValue = "";
        }
      },
      [dirty],
    ),
  );

  const edit = (patch: PlatformPublishingPackEdits) => {
    setMessage("");
    setEdits((current) => ({
      ...current,
      ...patch,
      listing: { ...current.listing, ...patch.listing },
    }));
  };
  async function persist() {
    if (!view?.draft) throw new Error("Generate the publishing pack first.");
    if (!dirty) return view;
    const next = await api.updatePublishingPack({
      ...scope,
      expectedRevision: view.revision,
      edits,
    });
    accept(next);
    return next;
  }
  async function freeze() {
    const current = await persist();
    const existing = history?.revisions.find(
      (item) => item.draftRevision === current.revision,
    );
    if (existing) return existing.number;
    const idempotencyKey =
      keys.current.get(current.revision) ?? crypto.randomUUID();
    keys.current.set(current.revision, idempotencyKey);
    const revision = await api.savePublishingPackRevision({
      ...scope,
      expectedRevision: current.revision,
      idempotencyKey,
    });
    if (query.active()) refreshHistory((n) => n + 1);
    return revision.number;
  }
  async function act(action: () => Promise<void>) {
    if (lock.current) return;
    updateBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (failure) {
      if (query.active()) setError(errorText(failure));
    } finally {
      updateBusy(false);
    }
  }
  async function download(number: number, kind: "pack" | "plugin") {
    const file = await api.downloadPublishingPack({ ...scope, number, kind });
    await downloadPublishingPackFile(file);
    if (query.active())
      setMessage(`Downloaded ${file.filename} from revision ${number}.`);
  }
  async function regenerate() {
    const current = await persist();
    accept(
      await api.generatePublishingPack({
        ...scope,
        expectedRevision: current.revision,
      }),
    );
    if (query.active())
      setMessage("Draft refreshed from the server and latest evidence.");
  }

  return (
    <main className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-4xl space-y-5 px-6 py-6">
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() =>
            void act(async () => {
              if (dirty) await persist();
              onClose();
            })
          }
        >
          Back to releases
        </Button>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold">
              {directory === "openai" ? "ChatGPT" : "Claude"} publishing pack
            </h1>
            {draft && (
              <p className="break-all text-sm text-muted-foreground">
                {draft.server.name} · {draft.server.url}
              </p>
            )}
          </div>
          {view?.draft && (
            <div className="flex items-center gap-2">
              {view.gaps.length > 0 && (
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => setTab("review")}
                >
                  Review {view.gaps.length}{" "}
                  {view.gaps.length === 1 ? "gap" : "gaps"}
                </Button>
              )}
              <Badge variant="outline">
                {dirty
                  ? "Unsaved edits"
                  : view.gaps.length
                    ? "Draft"
                    : "Ready to submit"}
              </Badge>
            </div>
          )}
        </div>
        {error && (
          <div role="alert" className="space-y-2 text-sm text-destructive">
            <p>{error}</p>
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                setError("");
                setEdits({});
                reload((n) => n + 1);
              }}
            >
              {dirty ? "Discard local edits and reload" : "Retry"}
            </Button>
          </div>
        )}
        {pluginError && (
          <p role="alert" className="text-sm text-destructive">
            {pluginError}
          </p>
        )}
        {message && (
          <p role="status" className="text-sm">
            {message}
          </p>
        )}
        {!draft && onImport && (
          <Button variant="outline" disabled={busy} onClick={onImport}>
            Import ZIP or folder
          </Button>
        )}
        {!draft && !error && (
          <p role="status" className="text-sm text-muted-foreground">
            Preparing your publishing pack…
          </p>
        )}
        {draft && view && (
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            <div className="space-y-1 border-y border-border py-3 text-sm">
              <p className="font-medium">
                {directory === "openai"
                  ? `plugin.zip · v${draft.listing.version}`
                  : "Claude connector pack"}
              </p>
              <p className="text-muted-foreground">
                {directory === "openai"
                  ? "The team pack includes the portal upload ZIP, reviewer cases, evidence, and a gap report."
                  : "The team pack includes directory answers, reviewer cases, evidence, and a gap report."}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                onClick={() =>
                  void act(async () => {
                    const number = await freeze();
                    setMessage(`Saved revision ${number}.`);
                  })
                }
              >
                Save revision
              </Button>
              <Button
                variant="outline"
                onClick={() =>
                  void act(async () => download(await freeze(), "pack"))
                }
              >
                Download draft
              </Button>
              {directory === "openai" && (
                <Button
                  variant="outline"
                  onClick={() =>
                    void act(async () => download(await freeze(), "plugin"))
                  }
                >
                  Download plugin ZIP
                </Button>
              )}
              {dirty && (
                <Button
                  variant="outline"
                  onClick={() =>
                    void act(async () => {
                      await persist();
                      setMessage("Draft changes saved.");
                    })
                  }
                >
                  Save edits
                </Button>
              )}
              <Button variant="ghost" onClick={() => void act(regenerate)}>
                Regenerate
              </Button>
              {onImport && (
                <Button
                  variant="ghost"
                  onClick={() =>
                    void act(async () => {
                      if (dirty) await persist();
                      onImport();
                    })
                  }
                >
                  Import ZIP or folder
                </Button>
              )}
            </div>
            <Tabs value={tab} onValueChange={setTab}>
              <TabsList
                aria-label="Publishing pack"
                className="flex h-auto flex-wrap justify-start"
              >
                <TabsTrigger value="listing">Listing</TabsTrigger>
                <TabsTrigger value="cases">Reviewer cases</TabsTrigger>
                <TabsTrigger value="review">
                  Rehearsal &amp; evidence
                </TabsTrigger>
                <TabsTrigger value="revisions">Revisions</TabsTrigger>
              </TabsList>
              <TabsContent value="listing" className="space-y-4 pt-3">
                <PackListingFields
                  key={view.revision}
                  draft={draft}
                  onEdit={(listing) => edit({ listing })}
                  onIcon={(icon) =>
                    edit({
                      icon,
                      listing: { iconPath: `assets/${icon.filename}` },
                    })
                  }
                  onError={setError}
                />
                {directory === "openai" && (
                  <div className="space-y-2">
                    <Button
                      variant="outline"
                      disabled={!draft.listing.demoUrl}
                      onClick={() =>
                        void act(async () => {
                          const current = await persist();
                          accept(
                            await api.verifyPublishingPackVideo({
                              ...scope,
                              expectedRevision: current.revision,
                            }),
                          );
                          setMessage(
                            "Walkthrough playback checked from a signed-out session.",
                          );
                        })
                      }
                    >
                      Verify walkthrough playback
                    </Button>
                    {draft.evidence.video && (
                      <p className="text-sm">
                        {packStatus[draft.evidence.video.status]} ·{" "}
                        {draft.evidence.video.observation}
                      </p>
                    )}
                  </div>
                )}
              </TabsContent>
              <TabsContent value="cases" className="pt-3">
                <PackCases
                  key={view.revision}
                  draft={draft}
                  onEdit={(cases) => edit({ cases })}
                />
              </TabsContent>
              <TabsContent value="review" className="space-y-5 pt-3">
                <PackRehearsal
                  draft={draft}
                  scope={scope}
                  disabled={busy}
                  saveRevision={freeze}
                  flushAnswers={flushAnswers}
                  reviewerSettings={reviewerSettings}
                  onRun={(id) => {
                    setRunId(id);
                    setMessage(
                      "Reviewer case started. Refresh the evidence after the run completes.",
                    );
                  }}
                  onError={setError}
                  onBusy={updateBusy}
                />
                {currentRun && (
                  <PublishingPackRun runId={currentRun} />
                )}
                <Button variant="outline" onClick={() => void act(regenerate)}>
                  Refresh evidence
                </Button>
                <PackEvidence
                  draft={draft}
                  gaps={view.gaps}
                  previews={view.mediaPreviews ?? []}
                  refresh={() =>
                    void act(async () => {
                      const latest = await api.getPublishingPack(scope);
                      if (query.active())
                        query.replace({
                          ...view,
                          mediaPreviews: latest.mediaPreviews,
                        });
                    })
                  }
                  onApprove={(approvedMediaIds) => edit({ approvedMediaIds })}
                />
              </TabsContent>
              <TabsContent value="revisions" className="pt-3">
                {historyError && (
                  <p role="alert">
                    {historyError}{" "}
                    <Button
                      variant="link"
                      onClick={() => refreshHistory((n) => n + 1)}
                    >
                      Retry
                    </Button>
                  </p>
                )}
                {dirty && (
                  <p className="text-sm text-muted-foreground">
                    Save edits to update the comparison.
                  </p>
                )}
                <PackRevisions
                  history={history}
                  comparison={comparison}
                  baseline={baseline}
                  busy={busy}
                  openai={directory === "openai"}
                  onBaseline={setBaseline}
                  onMore={() =>
                    void act(async () => {
                      if (!history?.nextBefore) return;
                      const older = await api.listPublishingPackRevisions({
                        ...scope,
                        before: history.nextBefore,
                      });
                      if (query.active())
                        revisions.replace({
                          ...history,
                          revisions: [...history.revisions, ...older.revisions],
                          nextBefore: older.nextBefore,
                        });
                    })
                  }
                  onDownload={(number, kind) =>
                    void act(() => download(number, kind))
                  }
                />
              </TabsContent>
            </Tabs>
          </fieldset>
        )}
      </div>
    </main>
  );
}
