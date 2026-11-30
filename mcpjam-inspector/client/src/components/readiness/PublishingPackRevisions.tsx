import { Button } from "@mcpjam/design-system/button";
import type { PublishingPackComparison } from "@mcpjam/sdk/browser";
import type { readinessPlatformClient } from "@/lib/apis/directory-readiness-api";

type Client = ReturnType<typeof readinessPlatformClient>;
export type PackHistory = Awaited<
  ReturnType<Client["listPublishingPackRevisions"]>
>;
export type PackComparison = Awaited<
  ReturnType<Client["comparePublishingPack"]>
>;

function Changes({
  comparison,
  openai,
}: {
  comparison: PublishingPackComparison;
  openai: boolean;
}) {
  const lists: [string, string[]][] = [
    ["Tools added", comparison.tools.added],
    ["Tools changed", comparison.tools.changed],
    ["Tool definition changes", (comparison.toolFields ?? []).flatMap(tool =>
      tool.paths.map(path => `${tool.name} · ${path}`))],
    ["Tools removed", comparison.tools.removed],
    ["Changed listing fields", comparison.listingFields],
    ["Changed skills", comparison.skills],
    ["Changed assets", comparison.assets],
    ["Changed cases", comparison.changedCases],
    ["Cases to rerun", comparison.rerunCases],
  ];
  return (
    <div className="space-y-2 text-sm">
      {openai && (
        <p>
          {comparison.packageChanged
            ? "The ChatGPT upload ZIP changed."
            : "No changes to the ChatGPT upload ZIP were detected."}
        </p>
      )}
      {comparison.authenticationChanged && <p>Authentication changed.</p>}
      {comparison.endpointChanged && <p>Server endpoint changed.</p>}
      {comparison.rerunReviewer && <p>Run the reviewer sign-in check again.</p>}
      <dl className="space-y-1">
        {lists
          .filter(([, items]) => items.length)
          .map(([name, items]) => (
            <div className="flex flex-wrap gap-x-2" key={name}>
              <dt className="font-medium">{name}</dt>
              <dd>{items.join(", ")}</dd>
            </div>
          ))}
      </dl>
    </div>
  );
}

export function PackRevisions({
  history,
  comparison,
  baseline,
  busy,
  openai,
  onBaseline,
  onMore,
  onDownload,
}: {
  history: PackHistory | null;
  comparison: PackComparison | null;
  baseline?: number;
  busy: boolean;
  openai: boolean;
  onMore: () => void;
  onBaseline: (revision?: number) => void;
  onDownload: (number: number, kind: "pack" | "plugin") => void;
}) {
  return (
    <section className="space-y-4" aria-label="Saved publishing packs">
      <h3 className="font-medium">Saved revisions</h3>
      {!history ? (
        <p role="status">Loading revisions…</p>
      ) : !history.revisions.length ? (
        <p className="text-muted-foreground">
          Save a revision to keep an exact copy and compare it with the next
          draft.
        </p>
      ) : (
        <>
          <label className="flex items-center gap-2 text-sm">
            Compare this draft with
            <select
              value={baseline ?? ""}
              onChange={(e) =>
                onBaseline(e.target.value ? Number(e.target.value) : undefined)
              }
              className="rounded border border-border bg-background p-1"
            >
              <option value="">Default baseline</option>
              {history.revisions.map((rev) => (
                <option key={rev.number} value={rev.number}>
                  Revision {rev.number}
                </option>
              ))}
            </select>
          </label>
          {comparison?.baseline && (
            <p className="text-sm">
              Baseline: {comparison.baseline.label} · revision{" "}
              {comparison.baseline.number}
            </p>
          )}
          {comparison?.comparison && (
            <Changes comparison={comparison.comparison} openai={openai} />
          )}
          <ul className="divide-y divide-border">
            {history.revisions.map((revision) => (
              <li
                key={revision.number}
                className="flex flex-wrap items-center justify-between gap-3 py-2"
              >
                <span className="font-medium">Revision {revision.number}</span>
                <span className="text-xs text-muted-foreground">
                  {new Date(revision.createdAt).toLocaleString()}
                </span>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => onDownload(revision.number, "pack")}
                  >
                    Download pack
                  </Button>
                  {openai && revision.pluginSha256 && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => onDownload(revision.number, "plugin")}
                    >
                      Download plugin ZIP
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
          {history.nextBefore && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={onMore}
            >
              Load older revisions
            </Button>
          )}
        </>
      )}
    </section>
  );
}
