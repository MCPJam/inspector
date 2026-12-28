import { useState } from "react";
import {
  Check,
  ChevronDown,
  CircleAlert,
  Loader2,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { JsonEditor } from "@/components/ui/json-editor";
import "./chat-motion.css";
import "./reasoning-part.css";

export type ToolCallStatus = "running" | "done" | "error";

export interface ToolCallGroupItem {
  id: string;
  toolName: string;
  /** The call in plain words, such as "Searched issues for login bug". */
  summary: string;
  status: ToolCallStatus;
  durationMs?: number;
  icon?: LucideIcon;
  input?: unknown;
  output?: unknown;
  errorText?: string;
}

export interface ToolCallGroupProps {
  calls: ToolCallGroupItem[];
  defaultOpen?: boolean;
  className?: string;
}

const MAX_MARKS = 4;
const ROW_STAGGER_MS = 40;

export function formatToolDuration(ms: number) {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
}

export function toolGroupLabel(calls: ToolCallGroupItem[]) {
  const running = calls.find((call) => call.status === "running");
  if (running) return running.summary;
  const failed = calls.filter((call) => call.status === "error").length;
  if (calls.length === 1) {
    return failed ? `${calls[0].summary}, failed` : calls[0].summary;
  }
  const used = `Used ${calls.length} ${calls.length === 1 ? "tool" : "tools"}`;
  return failed ? `${used}, ${failed} failed` : used;
}

function StatusGlyph({ status }: { status: ToolCallStatus }) {
  if (status === "running") {
    return (
      <Loader2
        className="h-3.5 w-3.5 shrink-0 animate-spin text-primary motion-reduce:animate-none"
        aria-label="Running"
      />
    );
  }
  if (status === "error") {
    return (
      <CircleAlert
        className="chat-status-pop h-3.5 w-3.5 shrink-0 text-destructive"
        aria-label="Failed"
      />
    );
  }
  return (
    <Check
      className="chat-status-pop h-3.5 w-3.5 shrink-0 text-success"
      aria-label="Done"
    />
  );
}

function ToolMarks({ calls }: { calls: ToolCallGroupItem[] }) {
  const marks = [...new Set(calls.map((call) => call.icon ?? Wrench))].slice(
    0,
    MAX_MARKS,
  );
  const live = new Set(
    calls
      .filter((call) => call.status === "running")
      .map((call) => call.icon ?? Wrench),
  );
  return (
    <span className="flex shrink-0 items-center gap-0.5" aria-hidden>
      {marks.map((Icon, index) => (
        <ToolMark key={index} icon={Icon} live={live.has(Icon)} index={index} />
      ))}
    </span>
  );
}

export function ToolMark({
  icon: Icon,
  live = false,
  index = 0,
}: {
  icon: LucideIcon;
  live?: boolean;
  index?: number;
}) {
  return (
    <span
      className={cn(
        "chat-row-enter chat-mark flex h-5 w-5 shrink-0 items-center justify-center rounded-md border border-primary/25",
        live && "chat-mark-live",
      )}
      style={{ animationDelay: `${index * 40}ms` }}
      aria-hidden
    >
      <Icon className="h-3 w-3 text-primary" />
    </span>
  );
}

export function Payload({ label, value }: { label: string; value: unknown }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[10px] font-semibold uppercase tracking-wide text-foreground/75">
        {label}
      </span>
      <div className="max-h-48 overflow-auto rounded-md border border-border/30 bg-muted/20">
        <JsonEditor
          height="100%"
          value={value}
          className="p-2 text-[11px]"
          collapsible
          defaultExpandDepth={2}
          viewOnly
        />
      </div>
    </div>
  );
}

export function Reveal({ open, children }: { open: boolean; children: React.ReactNode }) {
  return (
    <div
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
      )}
    >
      <div className="min-h-0 overflow-hidden" inert={!open}>
        {children}
      </div>
    </div>
  );
}

function ToolCallRow({
  call,
  index,
}: {
  call: ToolCallGroupItem;
  index: number;
}) {
  const [open, setOpen] = useState(false);
  const hasDetail =
    call.input !== undefined ||
    call.output !== undefined ||
    call.errorText !== undefined;
  return (
    <li
      className="chat-row-enter"
      style={{ animationDelay: `${index * ROW_STAGGER_MS}ms` }}
    >
      <button
        type="button"
        disabled={!hasDetail}
        aria-expanded={hasDetail ? open : undefined}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted/50 disabled:cursor-default disabled:hover:bg-transparent"
      >
        <StatusGlyph status={call.status} />
        <span
          data-ph-no-capture
          className="ph-no-capture min-w-0 flex-1 truncate text-foreground"
        >
          {call.summary}
        </span>
        <span className="hidden shrink-0 font-mono text-[11px] text-foreground/75 sm:inline">
          {call.toolName}
        </span>
        {call.durationMs !== undefined && call.status !== "running" && (
          <span className="chat-text-swap shrink-0 tabular-nums text-[11px] text-foreground/75">
            {formatToolDuration(call.durationMs)}
          </span>
        )}
      </button>
      {hasDetail && (
        <Reveal open={open}>
          <div className="flex flex-col gap-2 px-2 pb-2 pl-7 pt-1">
            {call.input !== undefined && (
              <Payload label="Input" value={call.input} />
            )}
            {call.errorText !== undefined ? (
              <p className="text-xs text-destructive">{call.errorText}</p>
            ) : (
              call.output !== undefined && (
                <Payload label="Output" value={call.output} />
              )
            )}
          </div>
        </Reveal>
      )}
    </li>
  );
}

/**
 * A run of tool calls from one assistant turn, folded into a single row: the
 * tools' marks, what is happening now in plain words, and the total time.
 * Opening it lists each call; opening a call shows its input and output.
 */
export function ToolCallGroup({
  calls,
  defaultOpen = false,
  className,
}: ToolCallGroupProps) {
  const [open, setOpen] = useState(defaultOpen);
  if (calls.length === 0) return null;
  const running = calls.some((call) => call.status === "running");
  const totalMs = calls.reduce((sum, call) => sum + (call.durationMs ?? 0), 0);
  const label = toolGroupLabel(calls);
  return (
    <div
      data-slot="tool-call-group"
      className={cn(
        "rounded-xl border border-border/60 bg-card text-card-foreground",
        className,
      )}
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm"
      >
        <ToolMarks calls={calls} />
        <span className="min-w-0 flex-1 truncate">
          <span
            key={label}
            data-ph-no-capture
            className={cn(
              "ph-no-capture chat-text-swap inline-block max-w-full truncate align-bottom text-foreground/75",
              running && "reasoning-shimmer-text chat-shimmer-brand",
            )}
          >
            {label}
          </span>
        </span>
        {!running && totalMs > 0 && (
          <span className="chat-text-swap shrink-0 tabular-nums text-xs text-foreground/75">
            {formatToolDuration(totalMs)}
          </span>
        )}
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none",
            open && "rotate-180",
          )}
          aria-hidden
        />
      </button>
      <Reveal open={open}>
        {open && (
          <ul className="flex flex-col gap-0.5 border-t border-border/40 px-1 py-1">
            {calls.map((call, index) => (
              <ToolCallRow key={call.id} call={call} index={index} />
            ))}
          </ul>
        )}
      </Reveal>
    </div>
  );
}
