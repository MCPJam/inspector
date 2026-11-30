import { useMemo, useRef, useState, type ReactNode, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { Braces, ListTree, ChevronRight, ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@mcpjam/design-system/tabs";
import { JsonEditor } from "@/components/ui/json-editor";
import { CopyValueButton } from "@/components/connection/shared/CopyValueButton";
import { resolveTraceRawPayloadValue, type TraceRawView } from "./trace-raw-view";

type Props = Parameters<typeof TraceRawView>[0];
type Match = { lineNumber: number; start: number; end: number };
const compactRailTriggerClass =
  "h-8 w-fit flex-none justify-start rounded-md border-transparent px-2 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:border-transparent data-[state=active]:bg-muted/60 data-[state=active]:text-foreground data-[state=active]:shadow-none dark:data-[state=active]:border-transparent dark:data-[state=active]:bg-muted/50 dark:data-[state=active]:text-foreground sm:w-full";
const viewTriggerClass = "h-[33px] flex-none rounded-none border-0 border-b-2 border-transparent px-2.5 text-xs shadow-none data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none dark:data-[state=active]:border-foreground dark:data-[state=active]:bg-transparent";

function findMatches(source: string, query: string): Match[] {
  if (!query) return [];
  const matches: Match[] = [];
  const needle = query.toLocaleLowerCase();
  source.split("\n").forEach((line, lineIndex) => {
    const lowered = line.toLocaleLowerCase();
    let from = 0;
    let found = lowered.indexOf(needle, from);
    while (found >= 0) {
      matches.push({ lineNumber: lineIndex + 1, start: found, end: found + needle.length });
      from = found + needle.length;
      found = lowered.indexOf(needle, from);
    }
  });
  return matches;
}

function topLevelEntries(trace: unknown): Array<[string, unknown]> {
  if (trace == null) return [];
  if (Array.isArray(trace)) return trace.map((value, index) => [`[${index}]`, value]);
  if (typeof trace === "object") return Object.entries(trace);
  return [["Value", trace]];
}

function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? "null";
}

export function EvalRawPayloadInspector({ trace, requestPayloadHistory }: Props) {
  const [view, setView] = useState("keys");
  const rawPayload = useMemo(
    () => resolveTraceRawPayloadValue(trace, requestPayloadHistory),
    [trace, requestPayloadHistory],
  );
  const entries = useMemo(() => topLevelEntries(rawPayload), [rawPayload]);
  const source = useMemo(() => {
    try {
      return jsonText(rawPayload);
    } catch {
      return "";
    }
  }, [rawPayload]);
  const hasPayload = rawPayload != null && source.length > 0;
  const [selectedKey, setSelectedKey] = useState({ source, value: "key-0" });
  const payloadChanged = selectedKey.source !== source;
  if (payloadChanged) setSelectedKey({ source, value: "key-0" });
  const selectedKeyValue = payloadChanged ? "key-0" : selectedKey.value;

  return (
    <Tabs
      value={view}
      onValueChange={setView}
      className="flex min-h-0 min-w-0 flex-col gap-2"
      data-testid="eval-raw-payload-inspector"
    >
      <TabsList aria-label="Raw payload views" className="h-[34px] w-full shrink-0 justify-start rounded-none border-b border-border bg-transparent p-0">
        <TabsTrigger value="keys" className={viewTriggerClass}><ListTree aria-hidden />Key inspector</TabsTrigger>
        <TabsTrigger value="full" className={viewTriggerClass}><Braces aria-hidden />Full payload</TabsTrigger>
      </TabsList>
      <TabsContent value="keys" className="flex min-h-0 min-w-0 flex-none data-[state=inactive]:hidden">
        {entries.length ? (
          <Tabs
            orientation="vertical"
            value={selectedKeyValue}
            onValueChange={(value) => setSelectedKey({ source, value })}
            className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 sm:grid sm:grid-cols-[minmax(105px,.38fr)_minmax(0,1fr)]"
          >
            <TabsList
              aria-label="Top-level payload keys"
              className="flex h-auto w-fit max-w-full shrink-0 flex-row items-center justify-start gap-[3px] overflow-x-auto rounded-none bg-transparent p-0 sm:w-auto sm:flex-col sm:items-stretch sm:self-stretch sm:overflow-x-hidden sm:overflow-y-auto sm:border-r sm:border-border/40 sm:pr-2"
            >
              {entries.map(([key], index) => (
                <TabsTrigger
                  key={`${key}-${index}`}
                  value={`key-${index}`}
                  className={compactRailTriggerClass}
                >
                  {key}<ChevronRight className="ml-auto size-3 text-muted-foreground" aria-hidden />
                </TabsTrigger>
              ))}
            </TabsList>
            {entries.map(([key, value], index) => (
              <TabsContent key={`${key}-${index}`} value={`key-${index}`} className="min-h-0 min-w-0 flex-1 data-[state=inactive]:hidden">
                <section className="flex min-w-0 flex-col rounded-md border border-border/40 p-2">
                  <header className="mb-2 flex items-center justify-between gap-3">
                    <h3 className="min-w-0 truncate text-xs font-medium text-foreground">{key}</h3>
                    <CopyValueButton value={jsonText(value)} subject={`value for ${key}`} label="Copy JSON" />
                  </header>
                  <div className="min-w-0" style={{ height: Math.min(Math.max(jsonText(value).split("\n").length * 18 + 16, 64), 270) }}>
                    <JsonEditor
                      value={value}
                      viewOnly
                      showLineNumbers={false}
                      collapsible={false}
                      wrapLongLinesInView
                      height="100%"
                    />
                  </div>
                </section>
              </TabsContent>
            ))}
          </Tabs>
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center rounded-md border border-border/40 bg-background/50 p-4 text-sm text-muted-foreground" role="status">
            {hasPayload ? "This payload has no top-level keys." : "No stored payload is available."}
          </div>
        )}
      </TabsContent>
      <TabsContent value="full" className="flex min-h-0 min-w-0 flex-none flex-col gap-2 data-[state=inactive]:hidden">
        <FullPayloadPane source={source} hasPayload={hasPayload} />
      </TabsContent>
    </Tabs>
  );
}

function FullPayloadPane({ source, hasPayload }: { source: string; hasPayload: boolean }) {
  const [search, setSearch] = useState({ source, query: "", index: 0 });
  const payloadChanged = search.source !== source;
  if (payloadChanged) setSearch({ source, query: "", index: 0 });
  const query = payloadChanged ? "" : search.query;
  const documentRef = useRef<HTMLDivElement>(null);
  const matches = useMemo(() => findMatches(source, query.trim()), [source, query]);
  const activeIndex = matches.length
    ? Math.min(payloadChanged ? 0 : search.index, matches.length - 1)
    : 0;
  const lines = useMemo(() => source.split("\n"), [source]);
  const matchesByLine = useMemo(() => {
    const byLine = new Map<number, Array<{ match: Match; index: number }>>();
    matches.forEach((match, index) => {
      const lineMatches = byLine.get(match.lineNumber) ?? [];
      lineMatches.push({ match, index });
      byLine.set(match.lineNumber, lineMatches);
    });
    return byLine;
  }, [matches]);

  const move = (delta: number) => {
    if (!matches.length) return;
    const index = (activeIndex + delta + matches.length) % matches.length;
    setSearch({ source, query, index });
    documentRef.current
      ?.querySelector<HTMLElement>(`[data-match-index="${index}"]`)
      ?.scrollIntoView({ block: "nearest" });
  };
  const handleSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    move(event.shiftKey ? -1 : 1);
  };
  const renderLine = (line: string, lineNumber: number): ReactNode => {
    const lineMatches = matchesByLine.get(lineNumber) ?? [];
    if (!lineMatches.length) return line || " ";
    const parts: ReactNode[] = [];
    let cursor = 0;
    for (const { match, index } of lineMatches) {
      if (match.start > cursor) parts.push(line.slice(cursor, match.start));
      const active = index === activeIndex;
      parts.push(
        <mark
          key={`${lineNumber}-${match.start}`}
          data-testid="raw-payload-match"
          data-match-index={index}
          data-active={active ? "true" : "false"}
          className={active ? "rounded bg-primary/35 text-foreground ring-2 ring-primary" : "rounded bg-primary/15 text-foreground"}
        >
          {line.slice(match.start, match.end)}
        </mark>,
      );
      cursor = match.end;
    }
    if (cursor < line.length) parts.push(line.slice(cursor));
    return parts;
  };

  return (
    <>
      <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-2">
        <div className="relative flex min-w-[12rem] flex-1 items-center">
          <Search className="pointer-events-none absolute left-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <input
            aria-label="Search full payload"
            placeholder="Search keys or values"
            value={query}
            onChange={(event) => {
              const next = event.target.value;
              flushSync(() => setSearch({ source, query: next, index: 0 }));
              if (next.trim()) {
                documentRef.current
                  ?.querySelector<HTMLElement>('[data-match-index="0"]')
                  ?.scrollIntoView({ block: "nearest" });
              }
            }}
            onKeyDown={handleSearchKey}
            className="h-9 min-w-0 w-full rounded-md border border-input bg-background pl-8 pr-9 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-testid="raw-payload-search"
          />
          {query ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setSearch({ source, query: "", index: 0 })}
              className="absolute right-1 inline-flex h-7 w-7 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : null}
        </div>
        <span className="min-w-14 text-center text-xs text-muted-foreground" aria-live="polite">
          {matches.length ? `${activeIndex + 1} of ${matches.length}` : query.trim() ? "0 matches" : ""}
        </span>
        <Button variant="outline" size="sm" className="h-7 w-7 p-0" disabled={!matches.length} onClick={() => move(-1)} aria-label="Previous match" title="Previous match">
          <ChevronUp className="h-4 w-4" aria-hidden="true" />
        </Button>
        <Button variant="outline" size="sm" className="h-7 w-7 p-0" disabled={!matches.length} onClick={() => move(1)} aria-label="Next match" title="Next match">
          <ChevronDown className="h-4 w-4" aria-hidden="true" />
        </Button>
        {hasPayload ? <CopyValueButton value={source} subject="full payload" label="Copy JSON" /> : null}
      </div>
      {hasPayload ? (
        <div
          ref={documentRef}
          role="region"
          aria-label="Full JSON payload"
          tabIndex={0}
          className="h-[270px] min-h-0 min-w-0 flex-none overflow-auto rounded-md bg-background/80 p-2 font-mono text-xs leading-[18px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="raw-payload-document"
        >
          {lines.map((line, index) => (
            <div key={index} className="grid min-w-0 grid-cols-[3.5rem_minmax(0,1fr)]" data-line-number={index + 1}>
              <span aria-hidden="true" className="select-none pr-3 text-right text-muted-foreground/70">{index + 1}</span>
              <code className="min-w-0 whitespace-pre-wrap break-words">{renderLine(line, index + 1)}</code>
            </div>
          ))}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center rounded-md border border-border/40 bg-background/50 p-4 text-sm text-muted-foreground" role="status">No stored payload is available.</div>
      )}
    </>
  );
}
