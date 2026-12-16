import { Dialog, DialogContent, DialogTitle } from "@mcpjam/design-system/dialog";
import { useState } from "react";
import { Button } from "@mcpjam/design-system/button";
import { generatePublishingDraft, type DirectoryFlow } from "@mcpjam/sdk/browser";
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

import { BookOpen, Check, WandSparkles } from "lucide-react";
import { cn } from "@mcpjam/design-system/cn";
import { ReadinessCheckStatus } from "./ReadinessCheckStatus";
import { prepareEnabled, type Phase } from "./PhaseNav";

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
        <WandSparkles aria-hidden /> {busy ? "Suggesting…" : "Suggest"}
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
  go,
  name,
  url,
  useSavedUrl,
  pluginsEnabled,
}: {
  phase: Phase;
  flow: DirectoryFlow;
  session: DirectorySubmissionSession;
  scope: SubmissionScope;
  go: (phase: Phase) => void;
  name: string;
  url?: string;
  useSavedUrl: boolean;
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

  const values = useSavedUrl && url ? { ...session.values, [serverKey]: url } : session.values;
  const issues = useSavedUrl ? session.reviewIssues.filter(({ key }) => key !== serverKey) : session.reviewIssues;
  const step = flow.steps[index];
  const last = index === flow.steps.length - 1;
  const review = phase === "Submit & track";
  const directory = chat ? "ChatGPT" : "Claude";
  const marks = flow.steps.map((item, i) => {
    if (i === flow.steps.length - 1) return "Summary";
    if (item.id === "compliance" || item.id === "submit") return "Portal";
    if (item.id === "upload" && !version) return "To do";
    if (session.view?.steps[i]?.counts.blockers) return "Fix";
    if (
      item.fields.some(
        (field) =>
          portalInput(field) &&
          (field.managedBy === "package"
            ? field.required && !packageValue(pack.plugin, field.key)
            : issues.some((issue) => issue.key === field.key)),
      )
    )
      return "To do";
    return "";
  });
  const open = marks.filter((mark) => mark === "Fix" || mark === "To do").length;
  const [visited, setVisited] = useState(new Set<number>());
  function jump(next: number) {
    setVisited((previous) => new Set(previous).add(index));
    setIndex(next);
  }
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
    <div className="space-y-5 py-5">
      {review ? (
        <ReadinessCheckStatus directory={directory} {...scope} />
      ) : (
        <div className="border-b pb-4">
          <p className="font-semibold">
            {open} {open === 1 ? "section" : "sections"} with open items
          </p>
          <p className="text-sm text-muted-foreground">
            * Required ·{" "}
            {session.error || session.conflict
              ? "Check unsaved edits"
              : session.saving
                ? "Saving…"
                : "Changes save automatically"}
          </p>
        </div>
      )}
      {chat && (!review || !prepareEnabled) && (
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
      {(!chat || (pluginsEnabled && pack.plugin)) && last && !review && (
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
        <div className="grid items-start gap-6 @[48rem]:grid-cols-[14rem_minmax(0,1fr)]">
          <nav
            aria-label="Portal steps"
            className="grid gap-1 border-b pb-3 @[48rem]:border-r @[48rem]:border-b-0 @[48rem]:pr-4"
          >
            <h2 className="px-2 pb-2 text-sm font-medium">{directory} application</h2>
            {flow.steps.map((item, i) => (
              <Button
                key={item.id}
                variant={index === i ? "secondary" : "ghost"}
                className="h-auto justify-start gap-2 whitespace-normal px-2 py-2 text-left font-normal"
                aria-label={i + 1 + ". " + item.title}
                aria-current={index === i ? "step" : undefined}
                onClick={() => jump(i)}
              >
                <span className="grid size-5 shrink-0 place-items-center rounded border bg-background text-xs">
                  {i + 1}
                </span>
                {item.title}
                {marks[i] ? (
                  <span
                    className={cn(
                      "ml-auto shrink-0 rounded border px-1.5 py-0.5 text-xs font-medium",
                      marks[i] === "Fix"
                        ? "border-destructive/40 bg-destructive/10"
                        : marks[i] !== "Summary" && "border-warning/40 bg-warning/10",
                    )}
                  >
                    {marks[i]}
                  </span>
                ) : (
                  <Check aria-label="Complete" className="ml-auto text-success" />
                )}
              </Button>
            ))}
          </nav>
          <section key={step.id} className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-2xl font-bold tracking-tight">{step.title}</h2>
              <Button asChild variant="outline" size="sm">
                <a href={flow.source.url} target="_blank" rel="noreferrer">
                  <BookOpen aria-hidden />
                  {directory} publishing guide
                </a>
              </Button>
            </div>
            {step.id !== "listing" && <p className="text-sm text-muted-foreground">{step.intro}</p>}
            {chat && step.id === "reviewer" && (
              <p className="text-sm text-muted-foreground">
                For initial MCP review, provide five positive and three negative cases and a video walkthrough.
                Complete editable fields in Review details. If sign-in is required, enter a dedicated test
                account and sign-in steps there, never in the ZIP.
              </p>
            )}
            <div className="grid items-start gap-4 @[54rem]:grid-cols-2">
              {step.fields.map((field) => {
                if (/\.(identity|expected|fixtures)/.test(field.key)) return null;
                if (chat && step.id === "reviewer" && !portalInput(field)) return null;
                if (!portalInput(field))
                  return (
                    <p key={field.key} className="text-sm">
                      {field.label} · Complete separately in the portal
                    </p>
                  );
                if (field.managedBy === "package")
                  return (
                    <div key={field.key} className="break-words text-sm">
                      <p className="text-muted-foreground">{field.label} · ZIP draft</p>
                      {packageValue(pack.plugin, field.key) || "Check your plugin ZIP"}
                    </div>
                  );
                return (
                  <div
                    key={field.key}
                    className={cn(
                      "min-w-0 space-y-1.5",
                      step.id !== "listing" || field.control === "textarea" ? "col-span-full" : "",
                    )}
                  >
                    <PortalField
                      field={field}
                      value={values[field.key]}
                      serverUrl={url}
                      serverName={name}
                      compact
                      saved={
                        session.view?.answers.some(answer => answer.key === field.key && answer.value === values[field.key]) &&
                        !session.saving &&
                        !session.error &&
                        !session.conflict
                      }
                      issue={
                        visited.has(index) || values[field.key]
                          ? issues.find((issue) => issue.key === field.key)
                          : undefined
                      }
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
            </div>
          </section>
        </div>
      )}
      {review && (
        <section className="space-y-3 rounded-xl border p-5">
          <h2 className="text-lg font-semibold">{directory} portal</h2>
          {chat ? (
            <div className="space-y-2 text-sm text-muted-foreground">
              <p>
                <strong>First submission.</strong> Use a verified identity and an organization owner
                account or Apps Management Write permission. Include your MCP server in the first ZIP.
                You can’t add it to a skills-only plugin later.
              </p>
              <p>
                <strong>Review.</strong> Connect one server, verify the domain and wait for required
                scans. Resolve setup and validation errors, confirm policies and submit. Only one review
                can be active. After approval, select Publish plugin.
              </p>
              <p>
                <strong>After publication.</strong> Upload a new versioned ZIP for metadata, assets or
                skills. For hosted tool changes, deploy and wait for OpenAI’s daily scan or select
                Rescan in MCPs. Eligible changes go live independently. Appeals pause automatic updates.
              </p>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              Review your application, confirm compliance and submit in Claude.
            </p>
          )}
          <Button asChild>
            <a href={flow.submissionUrl} target="_blank" rel="noreferrer">
              Open {directory} portal
            </a>
          </Button>
        </section>
      )}
      <footer
        className={cn(
          "flex flex-wrap justify-between gap-2 border-t pt-3",
          !review && !last && "@[48rem]:ml-[15.5rem]",
        )}
      >
        <Button
          variant="outline"
          onClick={() => (review || index === 0 ? go("Check server") : jump(index - 1))}
        >
          {review || index === 0 ? "Back to checks" : "Back"}
        </Button>
        {!review && (
          <Button
            disabled={session.pluginSaving}
            onClick={() => (last ? go("Submit & track") : jump(index + 1))}
          >
            {last ? "Continue to Submit & track" : "Continue"}
          </Button>
        )}
      </footer>
    </div>
  );
}
