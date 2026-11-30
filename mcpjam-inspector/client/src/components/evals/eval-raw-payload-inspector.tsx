import { useMemo, useState, type KeyboardEvent } from "react";
import { Button } from "@mcpjam/design-system/button";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@mcpjam/design-system/tabs";
import { JsonEditor } from "@/components/ui/json-editor";
import { TraceRawView } from "./trace-raw-view";

type Props = Parameters<typeof TraceRawView>[0];
type Match = { lineNumber: number; line: string; offset: number };

function searchPayload(source: string, query: string): Match[] {
  if (!query) return [];
  const matches: Match[] = [];
  const needle = query.toLocaleLowerCase();
  let offset = 0;
  source.split("\n").forEach((line, index) => {
    const lowered = line.toLocaleLowerCase();
    let from = 0;
    let found = lowered.indexOf(needle, from);
    while (found >= 0) {
      matches.push({ lineNumber: index + 1, line, offset: offset + found });
      from = found + Math.max(query.length, 1);
      found = lowered.indexOf(needle, from);
    }
    offset += line.length + 1;
  });
  return matches;
}

function Highlight({ text, query }: { text: string; query: string }) {
  const index = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  if (!query || index < 0) return <>{text}</>;
  return <>{text.slice(0, index)}<mark className="rounded bg-primary/20 text-foreground">{text.slice(index, index + query.length)}</mark>{text.slice(index + query.length)}</>;
}

export function EvalRawPayloadInspector(props: Props) {
  const { trace } = props;
  const [query, setQuery] = useState("");
  const [navigation, setNavigation] = useState({ query: "", source: "", index: 0 });
  const source = useMemo(() => {
    try {
      return JSON.stringify(trace, null, 2) ?? "null";
    } catch {
      return "";
    }
  }, [trace]);
  const matches = useMemo(() => searchPayload(source, query.trim()), [source, query]);
  const current = navigation.query === query && navigation.source === source;
  const activeIndex = matches.length
    ? Math.min(current ? navigation.index : 0, matches.length - 1)
    : 0;

  const move = (delta: number) => {
    if (!matches.length) return;
    const index = (activeIndex + delta + matches.length) % matches.length;
    setNavigation({ query, source, index });
  };
  const handleSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      move(event.shiftKey ? -1 : 1);
    }
  };

  return (
    <Tabs defaultValue="full" className="flex min-h-0 min-w-0 flex-1 flex-col gap-2" data-testid="eval-raw-payload-inspector">
      <TabsList aria-label="Raw payload views" className="w-fit">
        <TabsTrigger value="full">Full payload</TabsTrigger>
        <TabsTrigger value="keys">Key inspector</TabsTrigger>
      </TabsList>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <input
          aria-label="Search full payload"
          placeholder="Search full payload…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={handleSearchKey}
          className="h-8 min-w-[12rem] flex-1 rounded-md border border-input bg-background px-3 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="raw-payload-search"
        />
        <span className="min-w-14 text-center text-xs text-muted-foreground" aria-live="polite">
          {matches.length ? `${activeIndex + 1} of ${matches.length}` : query ? "0 matches" : ""}
        </span>
        <Button variant="outline" size="sm" disabled={!matches.length} onClick={() => move(-1)} aria-label="Previous match">Previous</Button>
        <Button variant="outline" size="sm" disabled={!matches.length} onClick={() => move(1)} aria-label="Next match">Next</Button>
      </div>
      {query.trim() ? (
        <div className="flex max-h-28 min-w-0 flex-col gap-1 overflow-auto" aria-label="Payload matches">
          {matches.slice(0, 100).map((match, index) => (
            <button
              key={`${match.offset}-${index}`}
              type="button"
              aria-current={index === activeIndex ? "true" : undefined}
              onClick={() => setNavigation({ query, source, index })}
              className={`truncate rounded px-2 py-1 text-left font-mono text-[11px] ${index === activeIndex ? "bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-muted"}`}
              data-testid="raw-payload-match"
            >
              <span className="mr-2 text-muted-foreground">L{match.lineNumber}</span>
              <Highlight text={match.line.trim()} query={query.trim()} />
            </button>
          ))}
          {matches.length > 100 ? <span className="text-xs text-muted-foreground">Showing first 100 of {matches.length} matches.</span> : null}
        </div>
      ) : null}
      <TabsContent value="full" className="min-h-0 min-w-0 flex-1 data-[state=inactive]:hidden">
        <TraceRawView {...props} preserveFullPayload />
      </TabsContent>
      <TabsContent value="keys" className="min-h-0 min-w-0 flex-1 overflow-auto rounded-md border border-border/40 bg-background/50">
        {trace == null ? (
          <div className="p-4 text-xs text-muted-foreground">No stored payload is available.</div>
        ) : (
          <JsonEditor value={trace} viewOnly collapsible defaultExpandDepth={3} showLineNumbers height="100%" />
        )}
      </TabsContent>
    </Tabs>
  );
}
