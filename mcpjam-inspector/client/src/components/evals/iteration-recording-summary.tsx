/**
 * The person's side of one iteration, above its trace (KES-1125): where the
 * run left its recording, the effort its journey took, and what a frozen run
 * skipped. Renders nothing for a row that carries none of it.
 */
import { CircleSlash, TriangleAlert } from "lucide-react";
import { cn } from "@mcpjam/design-system/cn";
import type { TestStep } from "@/shared/steps";
import { PreflightNotice } from "../evaluate/preflight-notice";
import { formatDuration } from "./helpers";
import {
  effortCounts,
  markHeadline,
  readIterationRecording,
  type RecordingMark,
} from "./recording-results";
import type { EvalIteration } from "./types";

const AFTER_LEAVING =
  "Record the case again, or add the missing reply or approval rule.";

function markLine(mark: RecordingMark): string {
  const step = mark.step === undefined ? "" : ` at step ${mark.step}`;
  return mark.kind === "question"
    ? `Declined “${mark.message ?? "a question"}”${mark.server ? ` from ${mark.server}` : ""}${step}`
    : `Denied ${mark.tool ?? "a tool call"}${mark.server ? ` on ${mark.server}` : ""}${step}`;
}

function Rows({
  title,
  icon,
  rows,
}: {
  title: string;
  icon: "mark" | "skip";
  rows: Array<{ label: string; reason: string }>;
}) {
  const Icon = icon === "mark" ? TriangleAlert : CircleSlash;
  return (
    <div className="space-y-1.5">
      <h4 className="text-xs font-semibold">{title}</h4>
      <ul className="space-y-1.5">
        {rows.map((row, index) => (
          <li key={index} className="flex items-start gap-2 text-xs">
            <Icon
              className={cn(
                "mt-0.5 size-3.5 shrink-0",
                icon === "mark" ? "text-warning" : "text-muted-foreground",
              )}
              aria-hidden
            />
            <span className="min-w-0">
              <span className="block text-foreground">{row.label}</span>
              {row.reason ? (
                <span className="block text-muted-foreground">
                  {row.reason}
                </span>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function IterationRecordingSummary({
  iteration,
  steps,
  className,
}: {
  iteration: Pick<EvalIteration, "status" | "effort" | "metadata">;
  /** The steps the iteration ran, from its snapshot. */
  steps: readonly TestStep[];
  className?: string;
}) {
  const recording = readIterationRecording(iteration, steps);
  if (!recording) return null;
  const { effort, marks, frozenSkips } = recording;
  const left = iteration.status === "left_recording";
  const listed = left ? marks.slice(1) : marks;
  const showEffort = Boolean(
    effort &&
      (effort.questions || effort.approvals || effort.clicks || effort.decisionMs),
  );
  if (!left && !listed.length && !showEffort && !frozenSkips) return null;
  return (
    <section
      aria-label="Recording"
      data-testid="iteration-recording"
      className={cn("space-y-3", className)}
    >
      {left ? (
        <PreflightNotice>
          <p className="font-medium text-foreground">
            {marks[0] ? markHeadline(marks[0]) : "Left the recording"}
          </p>
          <p className="text-muted-foreground">
            {marks[0]?.reason ??
              "The run declined a question or denied a tool call the case doesn't cover."}{" "}
            {AFTER_LEAVING}
          </p>
        </PreflightNotice>
      ) : null}
      {listed.length ? (
        <Rows
          title={left ? "Also left the recording" : "Left the recording"}
          icon="mark"
          rows={listed.map((mark) => ({
            label: markLine(mark),
            reason: mark.reason,
          }))}
        />
      ) : null}
      {effort && showEffort ? (
        <p className="text-xs" data-testid="iteration-effort">
          <span className="font-semibold">Effort</span>{" "}
          <span className="text-muted-foreground">
            {effortCounts(effort)}, {formatDuration(Math.round(effort.decisionMs))}{" "}
            in total
          </span>
        </p>
      ) : null}
      {frozenSkips ? (
        <Rows
          title="Skipped because this run replays recorded calls only"
          icon="skip"
          rows={frozenSkips}
        />
      ) : null}
    </section>
  );
}
