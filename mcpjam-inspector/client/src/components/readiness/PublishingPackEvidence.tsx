import { useState } from "react";
import { Button } from "@mcpjam/design-system/button";
import type {
  PublishingPackDraft,
  PublishingPackMedia,
  PublishingPackGap,
  PublishingCheckStatus,
} from "@mcpjam/sdk/browser";

type Previews = { id: string; url: string }[];
// Keep the three status labels consistent. Each check supplies its own observation and next action.
export const packStatus: Record<PublishingCheckStatus, string> = {
  passed: "Passed",
  failed: "Failed",
  unverified: "Could not verify",
};

function MediaPreview({
  previews,
  refresh,
  media,
  checked,
  onApprove,
}: {
  previews: Previews;
  refresh: () => void;
  media: PublishingPackMedia[];
  checked: string[];
  onApprove: (ids: string[]) => void;
}) {
  const [loaded, setLoaded] = useState("");
  const [failed, setFailed] = useState("");
  const [open, setOpen] = useState("");
  return (
    <div className="space-y-3">
      {media.map((item) => {
        const url = previews.find((preview) => preview.id === item.id)?.url;
        const approved = checked.includes(item.id);
        return (
          <div
            key={item.id}
            className="space-y-2 rounded-md border border-border p-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="break-all text-sm">{item.filename}</span>
              <Button
                size="sm"
                variant="outline"
                disabled={!url}
                onClick={() => {
                  setLoaded("");
                  setFailed("");
                  setOpen(open === item.id ? "" : item.id);
                }}
              >
                {open === item.id ? "Close preview" : "Preview"}
              </Button>
            </div>
            {open === item.id &&
              url &&
              (item.kind === "recording" ? (
                <video
                  className="max-h-80 w-full"
                  aria-label={item.filename}
                  src={url}
                  controls
                  onLoadedData={() => setLoaded(url)}
                  onError={() => setFailed(url)}
                  preload="metadata"
                />
              ) : (
                <img
                  className="max-h-80 object-contain"
                  src={url}
                  alt={item.filename}
                  onLoad={() => setLoaded(url)}
                  onError={() => setFailed(url)}
                />
              ))}
            {(!url || url === failed) && (
              <p className="text-xs text-muted-foreground">
                Refresh the link to load this private preview again.{" "}
                <Button variant="link" size="sm" onClick={refresh}>
                  Refresh preview links
                </Button>
              </p>
            )}
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                disabled={
                  !approved &&
                  !(url && open === item.id && loaded === url && failed !== url)
                }
                checked={approved}
                onChange={() =>
                  onApprove(
                    approved
                      ? checked.filter((id) => id !== item.id)
                      : [...checked, item.id],
                  )
                }
              />
              Include in the downloaded pack
            </label>
          </div>
        );
      })}
    </div>
  );
}

export function PackEvidence({
  draft,
  gaps,
  previews,
  refresh,
  onApprove,
}: {
  draft: PublishingPackDraft;
  gaps: PublishingPackGap[];
  previews: Previews;
  refresh: () => void;
  onApprove: (ids: string[]) => void;
}) {
  const { evidence } = draft;
  const reviewer = evidence.reviewer;
  return (
    <div className="space-y-5">
      <section aria-label="Reviewer evidence" className="space-y-2">
        <h3 className="font-medium">Reviewer evidence</h3>
        {reviewer ? (
          <div className="space-y-1">
            <p>{packStatus[reviewer.status]} · Tested in the MCPJam emulator</p>
            <p>{reviewer.observation}</p>
            <p className="text-xs text-muted-foreground">
              Scope: {reviewer.scope}{reviewer.signIn === "human-assisted" ? " · Human-assisted sign-in" : ""} · Run {reviewer.runId}
            </p>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            No reviewer result yet for this draft. Run a reviewer case to capture one.
          </p>
        )}
      </section>
      {!!gaps.length && (
        <section className="space-y-2" aria-label="Gaps to resolve">
          <h3 className="font-medium">Gaps to resolve</h3>
          <ul className="divide-y divide-border rounded-md border border-border px-3 text-sm">
            {gaps.map((gap) => (
              <li className="space-y-1 py-3" key={gap.id}>
                <p className="font-medium">{gap.observation}</p>
                <p>
                  {packStatus[gap.status]} · {gap.nextAction}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!evidence.checks.length && (
        <section className="space-y-2">
          <h3 className="font-medium">Check results</h3>
          <ul className="divide-y divide-border text-sm">
            {evidence.checks.map((check) => (
              <li className="space-y-1 py-2" key={check.id}>
                <p className="font-medium">
                  {check.title} · {packStatus[check.status]}
                </p>
                <p>{check.observation}</p>
                {check.nextAction && (
                  <p className="text-muted-foreground">{check.nextAction}</p>
                )}
                {check.runId && (
                  <p className="text-xs text-muted-foreground">
                    Run {check.runId}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {!!evidence.media.length && (
        <section className="space-y-2">
          <h3 className="font-medium">Approve emulator media for export</h3>
          <MediaPreview
            previews={previews}
            refresh={refresh}
            media={evidence.media}
            checked={evidence.media
              .filter((item) => item.approved)
              .map((item) => item.id)}
            onApprove={onApprove}
          />
        </section>
      )}
    </div>
  );
}
