import {
  PayloadStringFolds,
  usePayloadStringFolds,
} from "@/components/ui/json-editor/payload-string";
import { useJsonTreeState } from "@/components/ui/json-editor/use-json-tree-state";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import { JsonEditor } from "@/components/ui/json-editor";
import { CopyValueButton } from "@/components/ui/copy-value-button";
type Match = { start: number; end: number; index: number; active: boolean };
function findMatches(source: string, query: string): Match[] {
  if (!query || query.includes("\n")) return [];
  const escapedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const literal = new RegExp(escapedQuery, "giu");
  return Array.from(source.matchAll(literal), (match, index) => ({
    start: match.index,
    end: match.index + match[0].length,
    index,
    active: false,
  }));
}

export function FullPayloadPane({
  source,
  copyText = source,
  value,
  hasPayload,
  tree = false,
}: {
  source: string;
  copyText?: string;
  value: unknown;
  hasPayload: boolean;
  tree?: boolean;
}) {
  const { collapsedPaths, expandAll, collapseAll } = useJsonTreeState();
  const stringFolds = usePayloadStringFolds();
  const [copyFailed, setCopyFailed] = useState(false);
  const [search, setSearch] = useState({ source, query: "", index: 0 });
  const payloadChanged = search.source !== source;
  if (payloadChanged) setSearch({ source, query: "", index: 0 });
  const query = payloadChanged ? "" : search.query;
  const documentRef = useRef<HTMLDivElement>(null);
  const matches = useMemo(
    () => findMatches(source, query.trim()),
    [source, query],
  );
  const activeIndex = matches.length
    ? Math.min(payloadChanged ? 0 : search.index, matches.length - 1)
    : 0;
  const searchMatches = matches.map((match, index) => ({
    ...match,
    active: index === activeIndex,
  }));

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
  return (
    <>
      <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-2">
        <div className="relative flex min-w-[12rem] flex-1 items-center">
          <Search
            className="pointer-events-none absolute left-2.5 h-4 w-4 text-muted-foreground"
            aria-hidden="true"
          />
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
        {query.trim() && (
          <span
            className="min-w-14 text-center text-xs text-muted-foreground"
            aria-live="polite"
          >
            {matches.length
              ? `${activeIndex + 1} of ${matches.length}`
              : "0 matches"}
          </span>
        )}
        {matches.length > 1 && (
          <>
            <Button
              variant="outline"
              size="sm"
              className="h-7 w-7 p-0"
              onClick={() => move(-1)}
              aria-label="Previous match"
              title="Previous match"
            >
              <ChevronUp className="h-4 w-4" aria-hidden="true" />
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="h-7 w-7 p-0"
              onClick={() => move(1)}
              aria-label="Next match"
              title="Next match"
            >
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            </Button>
          </>
        )}
        {tree && !query.trim() && (
          <>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                expandAll();
                stringFolds.setAll(false);
              }}
            >
              Expand all
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                collapseAll(value);
                stringFolds.setAll(true);
              }}
            >
              Collapse all
            </Button>
          </>
        )}
        {hasPayload ? (
          <CopyValueButton
            value={copyText}
            subject="full payload"
            onCopyResult={(success) => setCopyFailed(!success)}
            label="Copy JSON"
          />
        ) : null}
      </div>
      {copyFailed && (
        <p role="alert" className="text-xs text-destructive">
          Could not copy JSON. Select the text and copy it manually.
        </p>
      )}
      {hasPayload ? (
        <div
          ref={documentRef}
          role="region"
          aria-label="Full payload"
          className={
            tree
              ? "min-h-0 min-w-0 flex-1 overflow-hidden"
              : "h-[270px] min-h-0 min-w-0 flex-none overflow-hidden rounded-md bg-background/80 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          }
          data-testid="raw-payload-document"
        >
          <PayloadStringFolds.Provider value={tree ? stringFolds : null}>
            <JsonEditor
              allowMaximize={!tree}
              collapsedPaths={collapsedPaths}
              value={value}
              viewOnly
              showLineNumbers
              collapsible={tree && !query.trim()}
              wrapLongLinesInView
              height="100%"
              searchMatches={searchMatches}
            />
          </PayloadStringFolds.Provider>
        </div>
      ) : (
        <div
          className="flex min-h-0 flex-1 items-center justify-center rounded-md border border-border/40 bg-background/50 p-4 text-sm text-muted-foreground"
          role="status"
        >
          No stored payload is available.
        </div>
      )}
    </>
  );
}
