import { useCallback, useState } from "react";
import type { DirectoryFlow, DirectoryFlowField, PublishingPackPlugin } from "@mcpjam/sdk/browser";
import { Button } from "@mcpjam/design-system/button";
import type { DirectorySubmissionSession } from "@/hooks/use-directory-submission";
import { readinessPlatformClient } from "@/lib/apis/directory-readiness-api";
import type { SubmissionScope } from "@/lib/apis/directory-submissions-api";
import { downloadPublishingPackFile } from "@/lib/apis/publishing-pack-files";
import { copyToClipboard } from "@/lib/clipboard";
import { downloadTextFile } from "@/lib/download-text-file";
import { toast } from "@/lib/toast";
import { answerText, reviewerOnly } from "./PortalReview";
import { usePublishingPackQuery } from "./use-publishing-pack-query";

export function useSubmissionPack(scope: SubmissionScope, version?: string) {
  const { projectId, submissionId } = scope;
  const read = useCallback(
    async (signal: AbortSignal) =>
      readinessPlatformClient().getPublishingPack({ projectId, submissionId }, { signal }),
    [projectId, submissionId],
  );
  const query = usePublishingPackQuery(version ? read : null, version);
  const [busy, setBusy] = useState(false);
  const draft = query.data?.draft;
  const source = draft?.plugin;
  function handoffPlugin() {
    if (!version || !draft || !source || source.sourceVersionId !== version) return;
    const listing = { ...source.listing };
    for (const [key, value] of Object.entries(draft.listing)) {
      if (draft.editedFields.includes(key)) Object.assign(listing, { [key]: value });
    }
    const cases = draft.editedFields.includes("cases") ? draft.cases : source.cases;
    return { ...source, listing, cases };
  }

  async function refresh(download: boolean, chat: boolean, save: () => Promise<boolean>) {
    if (busy) return;
    setBusy(true);
    try {
      if (!(await save()) || !query.active()) return;
      const api = readinessPlatformClient();
      const current = await api.getPublishingPack(scope);
      const next = await api.generatePublishingPack({ ...scope, expectedRevision: current.revision });
      if (!query.active()) return;
      query.replace(next);
      if (chat && next.draft?.plugin?.sourceVersionId !== version) {
        throw new Error(
          "The package source changed. Reopen the saved submission and review its Publishing Pack.",
        );
      }
      if (!download) return;
      const revision = await api.savePublishingPackRevision({
        ...scope,
        expectedRevision: next.revision,
        idempotencyKey: crypto.randomUUID(),
      });
      const file = await api.downloadPublishingPack({
        ...scope,
        number: revision.number,
        kind: chat ? "plugin" : "pack",
      });
      await downloadPublishingPackFile(file);
    } catch (error) {
      toast.error(
        error instanceof Error
          ? error.message
          : "Could not build the ZIP. Review your Publishing Pack and try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  return { busy, refresh, plugin: handoffPlugin() };
}

export function packageValue(plugin: PublishingPackPlugin | undefined, key: string) {
  if (!plugin) return;
  const { listing } = plugin;
  const values: Record<string, string | undefined> = {
    "listing.name": plugin.name,
    "listing.displayName": listing.displayName,
    "listing.shortDescription": listing.subtitle,
    "listing.description": listing.description,
    "listing.developer": listing.publisher,
    "listing.category": plugin.category,
    "listing.capabilities": plugin.capabilities?.join(", "),
    "listing.starterPrompts": plugin.starterPrompts?.join("\n"),
    "listing.website": listing.websiteUrl,
    "listing.support": listing.supportUrl,
    "listing.privacyPolicy": listing.privacyUrl,
    "listing.terms": listing.termsUrl,
    "reviewer.demoRecordingUrl": listing.demoUrl,
    "reviewer.releaseNotes": listing.releaseNotes,
    "mcp.serverUrl":
      Object.keys(plugin.servers).length === 1 ? Object.values(plugin.servers)[0] : undefined,
  };
  if (key === "reviewer.testCases" || key === "reviewer.negativeTestCases") {
    const kind = key === "reviewer.testCases" ? "positive" : "negative";
    return plugin.cases
      .filter((c) => c.kind === kind)
      .map((c) => [c.description, c.prompt, c.expected, c.tools.join(", ")].filter(Boolean).join("\n"))
      .join("\n\n");
  }
  return values[key];
}

export function portalInput(field: DirectoryFlowField) {
  if (reviewerOnly(field)) return false;
  if (["reviewer.loginUrl", "reviewer.tenant", "reviewer.signInSteps"].includes(field.key)) return false;
  return ![
    "submit.attestations",
    "submit.developerIdentity",
    "compliance.acknowledgments",
    "testLaunch.selfTested",
  ].includes(field.key);
}

export function SubmissionMaterials({
  flow,
  session,
  values,
  pack,
  onEdit,
}: {
  flow: DirectoryFlow;
  session: DirectorySubmissionSession;
  values: DirectorySubmissionSession["values"];
  pack: ReturnType<typeof useSubmissionPack>;
  onEdit?: (index: number) => void;
}) {
  const chat = flow.directory === "openai";
  const sections = flow.steps.map((step, index) => ({
    step,
    index,
    rows: step.fields.filter(portalInput).flatMap((field) => {
      const managed = field.managedBy === "package";
      const value = values[field.key];
      const text = managed ? packageValue(pack.plugin, field.key) : answerText(field, value);
      if (!managed && field.pairs && Array.isArray(value) && value.length) {
        const pairs = field.pairs;
        return value.flatMap((row, n) =>
          typeof row === "string"
            ? []
            : pairs.keys.map((key, i) => ({
                label: pairs.columns[i] + " " + (n + 1),
                text: row[key],
                managed,
              })),
        );
      }
      if ((!text || text === "—") && !field.required) return [];
      return [{ label: field.label, text: text === "—" ? undefined : text, managed }];
    }),
  }));
  function markdown() {
    const lines = [
      "# " + flow.title,
      flow.submissionUrl,
      chat
        ? "Check ZIP-managed fields after upload. Enter test credentials in OpenAI only if sign-in is required."
        : "Draft answers. Enter reviewer credentials separately.",
    ];
    if (pack.plugin) lines.push("Source ZIP: " + pack.plugin.version + " · " + pack.plugin.bundleHash);
    for (const { step, index, rows } of sections) {
      lines.push("## " + (index + 1) + ". " + step.title, step.intro);
      for (const row of rows)
        lines.push(
          "**" + row.label + "**\n" + (row.text || (row.managed ? "Check source ZIP" : "Missing")),
        );
    }
    downloadTextFile(flow.id + "-answers.md", lines.join("\n\n"), "text/markdown;charset=utf-8");
  }
  return (
    <section className="space-y-6 rounded-xl border p-5">
      <h2 className="text-lg font-semibold">Submission materials</h2>
      <div className="grid gap-5 border-b pb-5 sm:grid-cols-2">
        <div className="space-y-2">
          <Button
            variant="outline"
            disabled={session.pluginSaving || pack.busy || (chat && !session.view?.pluginVersionId)}
            onClick={() => void pack.refresh(true, chat, session.saveNow)}
          >
            {pack.busy ? "Building ZIP…" : "Download ZIP"}
          </Button>
          <p className="text-sm text-muted-foreground">
            {chat
              ? session.view?.pluginVersionId
                ? "Build a plugin ZIP from the saved Publishing Pack and review its edits in ChatGPT before submitting."
                : "Import a plugin in Prepare to build a ZIP for ChatGPT."
              : "Share the Claude connector snapshot, reviewer instructions, tests and gaps with your team."}
          </p>
        </div>
        <div className="space-y-2">
          <Button variant="outline" onClick={markdown}>
            Download Markdown
          </Button>
          <p className="text-sm text-muted-foreground">
            {chat
              ? "Compare these answers with the imported ZIP. Edit ZIP-managed fields in the package and upload it again."
              : "Keep these draft answers beside the Claude portal and paste each value as you go. Enter reviewer credentials separately."}
          </p>
        </div>
      </div>
      <ol>
        {sections.map(({ step, index, rows }) => (
          <li key={step.id} className="relative pb-6 pl-10 last:pb-0">
            {index < sections.length - 1 && (
              <span aria-hidden className="absolute bottom-1 left-3.5 top-8 border-l" />
            )}
            <span className="absolute left-0 top-0 grid size-7 place-items-center rounded-full bg-primary/10 text-sm font-medium">
              {index + 1}
            </span>
            <div className="flex items-start justify-between gap-3">
              <h3 className="font-medium leading-7">{step.title}</h3>
              {onEdit && index < sections.length - 1 && (
                <Button size="sm" variant="ghost" onClick={() => onEdit(index)}>
                  Edit
                </Button>
              )}
            </div>
            <p className="mb-3 text-sm text-muted-foreground">{step.intro}</p>
            {rows.map(({ label, text, managed }) => (
              <div
                key={label}
                className="grid items-start gap-2 border-t py-2 text-sm sm:grid-cols-[minmax(8rem,1fr)_minmax(0,3fr)_auto]"
              >
                <span className="text-muted-foreground">
                  {label}
                  {managed && text ? " · ZIP draft" : ""}
                </span>
                <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {text || (managed ? "Check source ZIP" : "Missing")}
                </span>
                {text && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="justify-self-start"
                    aria-label={"Copy " + label}
                    onClick={async () => {
                      if (await copyToClipboard(text)) toast.success("Copied " + label);
                      else toast.error("Select the answer and copy it manually.");
                    }}
                  >
                    Copy
                  </Button>
                )}
              </div>
            ))}
          </li>
        ))}
      </ol>
    </section>
  );
}
