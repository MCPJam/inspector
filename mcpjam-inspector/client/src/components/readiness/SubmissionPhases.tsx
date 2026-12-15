import { Dialog, DialogContent, DialogTitle } from "@mcpjam/design-system/dialog";
import { useState, type ReactNode } from "react";
import { Button } from "@mcpjam/design-system/button";
import { generatePublishingDraft, publishingHttpsUrl, type DirectoryFlow } from "@mcpjam/sdk/browser";
import { AddPluginModal } from "@/components/plugins/AddPluginModal";
import type { DirectorySubmissionSession } from "@/hooks/use-directory-submission";
import type { SubmissionScope } from "@/lib/apis/directory-submissions-api";
import { draftTestPlan } from "@/lib/apis/directory-test-plan-api";
import { toast } from "@/lib/toast";
import { PublishingPackEditor } from "./PublishingPackEditor";
import { PortalField } from "./PortalField";
import {
  packageValue,
  portalInput,
  SubmissionMaterials,
  useSubmissionPack,
} from "./SubmissionMaterials";

export const prepareEnabled = true;
export type Phase = "Check server" | "Prepare" | "Submit & track";

export function PhaseNav({
  phase,
  go,
  disabled,
}: {
  phase: Phase;
  go: (phase: Phase) => void;
  disabled: boolean;
}) {
  const phases: Phase[] = prepareEnabled
    ? ["Check server", "Prepare", "Submit & track"]
    : ["Check server", "Submit & track"];
  return (
    <ol aria-label="Submission phases" className="flex flex-wrap gap-2 border-b py-3">
      {phases.map((name, index) => (
        <li key={name} aria-current={name === phase ? "step" : undefined}>
          <Button
            size="sm"
            variant={name === phase ? "secondary" : "ghost"}
            disabled={disabled}
            onClick={() => go(name)}
          >
            {index + 1}. {name}
          </Button>
        </li>
      ))}
    </ol>
  );
}

function Suggest({
  scope,
  name,
  url,
  field,
  apply,
}: {
  scope: SubmissionScope;
  name: string;
  url: string;
  field: string;
  apply: (text: string) => void;
}) {
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  async function suggest() {
    setBusy(true);
    try {
      const tools =
        field === "listing.name"
          ? []
          : (await draftTestPlan(scope)).plan.tools.map(({ tool }) => ({ name: tool }));
      const draft = generatePublishingDraft({
        directory: "claude",
        server: { name, url, authentication: "", tools },
      });
      const text = field === "listing.name" ? draft.listing.displayName : draft.listing.description;
      if (text) setPreview(text);
      else toast.error("Connect the server to save its tool list, then try again.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not suggest wording. Try again.");
    } finally {
      setBusy(false);
    }
  }
  if (!preview)
    return (
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void suggest()}>
        {busy ? "Suggesting…" : "Suggest"}
      </Button>
    );
  return (
    <div className="space-y-2 rounded-lg bg-muted p-3 text-sm">
      <p>Suggested wording</p>
      <p>{preview}</p>
      <Button
        size="sm"
        onClick={() => {
          apply(preview);
          setPreview("");
        }}
      >
        Use suggestion
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setPreview("")}>
        Cancel
      </Button>
    </div>
  );
}

export function Application({
  phase,
  flow,
  session,
  scope,
  status,
  go,
  name,
  url,
  pluginsEnabled,
}: {
  phase: Phase;
  flow: DirectoryFlow;
  session: DirectorySubmissionSession;
  scope: SubmissionScope;
  status: ReactNode;
  go: (phase: Phase) => void;
  name: string;
  url?: string;
  pluginsEnabled: boolean;
}) {
  const [index, setIndex] = useState(0);
  const [editingPack, setEditingPack] = useState(false);
  const [upload, setUpload] = useState(false);
  const version = session.view?.pluginVersionId;
  const pack = useSubmissionPack(scope, editingPack ? undefined : version);
  const chat = flow.directory === "openai";
  // Older drafts may predate explicit URL selection. Use the saved endpoint
  // for the form and handoff without overwriting an existing answer.
  const serverKey = "connection.serverUrl";
  const useSavedUrl = !chat && !session.values[serverKey] && url && publishingHttpsUrl(url);
  const values = useSavedUrl ? { ...session.values, [serverKey]: url } : session.values;
  const issues = useSavedUrl ? session.issues.filter(({ key }) => key !== serverKey) : session.issues;
  const step = flow.steps[index];
  const last = index === flow.steps.length - 1;
  const review = phase === "Submit & track";
  if (editingPack)
    return (
      <Dialog open>
        <DialogContent className="flex h-[90vh] flex-col sm:max-w-5xl" showCloseButton={false}>
          <DialogTitle>Review ZIP draft</DialogTitle>
          <PublishingPackEditor
            {...scope}
            directory={chat ? "openai" : "claude"}
            onClose={() => setEditingPack(false)}
            pluginVersionId={version}
            flushAnswers={session.saveNow}
            lastRunId={session.view?.lastRunId ?? undefined}
          />
        </DialogContent>
      </Dialog>
    );
  function edit(i: number) {
    setIndex(i);
    go("Prepare");
  }
  return (
    <div className="mx-auto max-w-5xl space-y-6 py-5">
      {review && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">
            Submit in the official portal, then record your status here.
          </p>
          <Button asChild>
            <a target="_blank" rel="noreferrer" href={flow.submissionUrl}>
              Open {chat ? "ChatGPT" : "Claude"} portal
            </a>
          </Button>
        </div>
      )}
      {review && status}
      {chat && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {version && (
            <span className="break-all">
              Saved version {pack.plugin?.version} · {version}
            </span>
          )}
          {pluginsEnabled && (
            <Button
              variant="outline"
              disabled={session.pluginSaving || pack.busy}
              onClick={() => setUpload(true)}
            >
              {version ? "Replace ZIP" : "Upload ZIP"}
            </Button>
          )}
          {version && !pack.plugin && (
            <Button
              variant="outline"
              disabled={pack.busy}
              onClick={() => void pack.refresh(false, true, session.saveNow)}
            >
              Read ZIP fields
            </Button>
          )}
          {session.pluginError && <p role="alert">{session.pluginError}</p>}
          {upload && (
            <AddPluginModal
              isOpen
              onClose={() => setUpload(false)}
              projectId={scope.projectId}
              onInstalled={(plugin) => {
                setUpload(false);
                void session.saveNow().then((saved) => (saved ? session.setPlugin(plugin) : undefined));
              }}
            />
          )}
        </div>
      )}
      {(!chat || (pluginsEnabled && pack.plugin)) && (review || last) && (
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <Button
            variant="outline"
            disabled={pack.busy}
            onClick={async () => {
              if (await session.saveNow()) setEditingPack(true);
            }}
          >
            Review ZIP draft
          </Button>
          Saved ZIP edits override matching source fields when you download. Review listing copy and test
          prompts here.
        </div>
      )}
      {review || last ? (
        <SubmissionMaterials
          flow={flow}
          session={session}
          values={values}
          pack={pack}
          onEdit={prepareEnabled ? edit : undefined}
        />
      ) : (
        <div className="grid items-start gap-6 md:grid-cols-[14rem_minmax(0,1fr)]">
          <nav aria-label="Portal steps" className="grid gap-1">
            {flow.steps.map((item, i) => (
              <Button
                key={item.id}
                variant={index === i ? "secondary" : "ghost"}
                className="h-auto justify-start whitespace-normal text-left"
                onClick={() => setIndex(i)}
              >
                {i + 1}. {item.title}
              </Button>
            ))}
          </nav>
          <section key={step.id} className="min-w-0 space-y-5 rounded-xl border p-5">
            <h2 className="text-lg font-semibold">{step.title}</h2>
            <p className="text-sm text-muted-foreground">{step.intro}</p>
            {step.fields.map((field) => {
              if (/\.(identity|expected|fixtures)/.test(field.key)) return null;
              if (!portalInput(field))
                return (
                  <p key={field.key} className="text-sm">
                    {field.label} · Complete separately in the portal
                  </p>
                );
              if (field.managedBy === "package")
                return (
                  <div key={field.key} className="break-words text-sm">
                    <p className="text-muted-foreground">{field.label} · Source ZIP</p>
                    {packageValue(pack.plugin, field.key) || "Check your plugin ZIP"}
                  </div>
                );
              return (
                <div key={field.key} className="space-y-2">
                  <PortalField
                    field={field}
                    value={values[field.key]}
                    serverUrl={url}
                    serverName={name}
                    issue={issues.find((issue) => issue.key === field.key)}
                    onChange={(value) => session.setAnswer(field.key, value)}
                  />
                  {!chat && url && ["listing.name", "listing.description"].includes(field.key) && (
                    <Suggest
                      scope={scope}
                      name={name}
                      url={url}
                      field={field.key}
                      apply={(text) => session.setAnswer(field.key, text)}
                    />
                  )}
                </div>
              );
            })}
          </section>
        </div>
      )}
      <footer className="flex flex-wrap justify-between gap-2 border-t pt-4">
        <Button
          variant="outline"
          onClick={() => (review || index === 0 ? go("Check server") : setIndex(index - 1))}
        >
          {review || index === 0 ? "Back to checks" : "Back"}
        </Button>
        {!review && (
          <Button
            disabled={session.pluginSaving}
            onClick={() => (last ? go("Submit & track") : setIndex(index + 1))}
          >
            {last ? "Continue to Submit & track" : "Continue"}
          </Button>
        )}
      </footer>
    </div>
  );
}
