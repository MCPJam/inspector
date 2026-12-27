import { useState, type CSSProperties, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { AppBanner } from "@mcpjam/design-system/app-banner";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@mcpjam/design-system/cn";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@mcpjam/design-system/dropdown-menu";
import { ScenarioTaskChecklist } from "@/components/hosted/ScenarioTaskChecklist";
import { DetailBackLink } from "@/components/shared/detail-page-header";
import type { ScenarioTaskItem } from "@/types/chatUi";
import type { ThemeMode } from "@/types/preferences/theme";

export interface StudyFrameProps {
  /** Null until the link is redeemed: the client isn't known yet. */
  client: { label: string; logoSrc: string } | null;
  themeMode: ThemeMode;
  /** Absent while there is no link to copy. */
  onCopyLink?: () => void;
  tasks?: { scenarioId: string; items: readonly ScenarioTaskItem[] };
  /** The study preview's way back to the study. */
  onBackToStudy?: () => void;
  unreachableServerNames: string[];
  /** The client's look, for the stage while it holds the chat. */
  chatHost?: { hostStyle: string; style: CSSProperties };
}

type StudyControlsProps = Pick<
  StudyFrameProps,
  "onCopyLink" | "tasks" | "onBackToStudy"
>;

/**
 * The study page around the client: a bar, a line of notices, and a stage
 * that holds either the chat or one study step, never both.
 */
export function StudyFrame({
  unreachableServerNames,
  chatHost,
  children,
  ...bar
}: StudyFrameProps & { children: ReactNode }) {
  return (
    <div className="flex h-svh min-h-0 flex-col overflow-hidden bg-sidebar text-foreground">
      <StudyBar {...bar} />
      <StudyNotices unreachableServerNames={unreachableServerNames} />
      <main
        className={cn(
          "relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-t-2xl bg-background shadow-chrome-panel",
          chatHost && "scenario-host-shell",
        )}
        data-host-style={chatHost?.hostStyle}
        style={chatHost?.style}
      >
        {chatHost ? (
          children
        ) : (
          // A step can be taller than a short screen; the chat scrolls itself.
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            {children}
          </div>
        )}
      </main>
    </div>
  );
}

/** Names the client, not the study: a tester came to try something in it. */
function StudyBar({
  client,
  themeMode,
  ...controls
}: Omit<StudyFrameProps, "unreachableServerNames" | "chatHost">) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-3 px-3 sm:px-4 lg:px-6">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {controls.onBackToStudy ? (
          <span className="hidden shrink-0 items-center gap-2 sm:flex">
            <DetailBackLink
              label="Back to study"
              onBack={controls.onBackToStudy}
              testId="scenario-preview-back-to-study"
            />
            <span aria-hidden className="mx-1 h-5 w-px bg-border" />
          </span>
        ) : null}
        {client ? (
          <>
            <img
              src={client.logoSrc}
              alt=""
              className="size-5 shrink-0 object-contain"
            />
            <h1 className="min-w-0 truncate text-sm font-semibold">
              {client.label}
            </h1>
          </>
        ) : (
          <h1 className="sr-only">User testing</h1>
        )}
      </div>
      {/* Not a link: as one it dropped the study session and opened the app
          without asking, a step from the guest Playground. */}
      <img
        src={themeMode === "dark" ? "/mcp_jam_dark.png" : "/mcp_jam_light.png"}
        alt="MCPJam"
        // A phone makes room for the client's name, once there is one.
        className={cn(
          "h-4 w-auto shrink-0 object-contain",
          client && "hidden sm:block",
        )}
      />
      <div
        className={cn(
          "flex items-center justify-end gap-1.5",
          client ? "shrink-0 sm:flex-1" : "flex-1",
        )}
      >
        <StudyControls {...controls} />
      </div>
    </header>
  );
}

/** Where testers find these today; on a phone, Copy link goes in one menu. */
function StudyControls({
  onCopyLink,
  tasks,
  onBackToStudy,
}: StudyControlsProps) {
  return (
    <>
      {onCopyLink ? (
        <Button
          variant="ghost"
          size="sm"
          className="hidden text-muted-foreground sm:inline-flex"
          onClick={onCopyLink}
        >
          Copy link
        </Button>
      ) : null}
      {tasks ? (
        <ScenarioTaskChecklist
          scenarioId={tasks.scenarioId}
          tasks={tasks.items}
        />
      ) : null}
      {onCopyLink || onBackToStudy ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="size-8 sm:hidden"
              aria-label="More options"
            >
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {onBackToStudy ? (
              <DropdownMenuItem onSelect={onBackToStudy}>
                Back to study
              </DropdownMenuItem>
            ) : null}
            {onCopyLink ? (
              <DropdownMenuItem onSelect={onCopyLink}>
                Copy link
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </>
  );
}

/** One `AppBanner` per problem the tester can't fix, naming who can. */
function StudyNotices({
  unreachableServerNames,
}: Pick<StudyFrameProps, "unreachableServerNames">) {
  const names = unreachableServerNames.join(", ");
  const several = unreachableServerNames.length > 1;
  const [dismissed, setDismissed] = useState<string | null>(null);
  const shown = names !== "" && dismissed !== names;
  return (
    // Mounted while empty, so a notice that arrives is announced.
    <div aria-live="polite" className={cn(shown && "shrink-0 pb-2")}>
      {shown ? (
        <AppBanner emphasis="quiet" onDismiss={() => setDismissed(names)}>
          <span className="font-medium">
            {several ? `${unreachableServerNames.length} servers` : names}{" "}
            couldn&apos;t be reached.
          </span>{" "}
          {several ? `${names}. ` : null}Anything that needs{" "}
          {several ? "these servers" : "this server"} won&apos;t work in this
          session. You can still chat. Let whoever shared this link know.
        </AppBanner>
      ) : null}
    </div>
  );
}
