/**
 * The steps editor's run pane, behind `eval-recorded-cases`: Record opens the
 * case-bound Playground chat with recording on, Add check turns the next click
 * in an app into a widget check, and Stop proposes the case from the recording.
 */
import { Circle, Loader2, MousePointerClick, Square } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { AssertPickChooser } from "@/components/evals/assert-pick-chooser";
import { EvalLiveChatPanel, type EvalLiveChatPanelProps } from "@/components/evals/eval-live-chat-panel";
import { PreflightNotice } from "../preflight-notice";
import type { useCaseRecording } from "./use-case-recording";

type RecordPaneProps = Pick<EvalLiveChatPanelProps, "projectId" | "caseServerNames" | "initialPrompt" | "ensureServersReady"> & {
  recording: ReturnType<typeof useCaseRecording>;
};

const RECORD_GUTTER = "px-4 sm:px-6";

export function RecordPane({ recording, ...chat }: RecordPaneProps) {
  if (recording.phase === "idle") {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-10 py-10 text-center">
        <span className="flex size-11 items-center justify-center rounded-full border border-border bg-background">
          <Circle className="size-4 fill-destructive text-destructive" aria-hidden />
        </span>
        <h3 className="mt-4 text-base font-semibold">Record a run</h3>
        <p className="mt-1.5 max-w-sm text-sm text-muted-foreground">
          Record a run to turn your prompt, clicks and answers into steps. Checks are proposed from the run.
        </p>
        {recording.notice ? (
          <PreflightNotice className="mt-4 max-w-sm text-left">
            <p className="text-foreground">{recording.notice}</p>
          </PreflightNotice>
        ) : null}
        <Button type="button" className="mt-5 gap-2" onClick={recording.start}>
          <Circle className="size-3 fill-current" aria-hidden />
          Record
        </Button>
        <p className="mt-10 max-w-sm text-xs text-muted-foreground">
          Already tried it in the Playground? Open that chat and choose Save as test case.
        </p>
      </div>
    );
  }
  const stopping = recording.phase === "stopping";
  const added = recording.picks.length;
  return (
    <>
      <header className={`flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-border/60 py-2 ${RECORD_GUTTER}`}>
        <div className="flex flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <Circle className="size-2.5 shrink-0 fill-destructive text-destructive" aria-hidden />
          <span className="whitespace-nowrap text-xs font-medium">{stopping ? "Stopping after this turn" : "Recording"}</span>
          {added > 0 ? (
            <span className="whitespace-nowrap text-xs text-muted-foreground">{`${added} ${added === 1 ? "check" : "checks"} added`}</span>
          ) : null}
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-xs"
            aria-pressed={recording.picking}
            disabled={stopping}
            onClick={recording.togglePicking}
          >
            <MousePointerClick className="size-3.5" aria-hidden />
            Add check
          </Button>
          {stopping ? (
            <Button type="button" variant="ghost" size="sm" className="h-7 px-2.5 text-xs" onClick={recording.keepRecording}>
              Keep recording
            </Button>
          ) : null}
          <Button type="button" size="sm" className="h-7 gap-1.5 px-2.5 text-xs" disabled={stopping} onClick={recording.stop}>
            {stopping ? <Loader2 className="size-3 animate-spin" aria-hidden /> : <Square className="size-3 fill-current" aria-hidden />}
            Stop
          </Button>
        </div>
      </header>
      {recording.picking ? (
        <p className={`shrink-0 border-b border-border/60 py-2 text-xs text-muted-foreground ${RECORD_GUTTER}`}>
          Click anything in the app to check it.
        </p>
      ) : null}
      {recording.notice ? (
        <PreflightNotice className="m-3 shrink-0">
          <p className="text-foreground">{recording.notice}</p>
        </PreflightNotice>
      ) : null}
      <EvalLiveChatPanel
        {...chat}
        composerGutter={RECORD_GUTTER}
        recorder={recording.panel.recorder}
        onChatChange={recording.panel.onChatChange}
        onStreamingChange={recording.panel.onStreamingChange}
      />
      <AssertPickChooser pick={recording.pendingPick} onConfirm={recording.confirmPick} onCancel={recording.cancelPick} />
    </>
  );
}
