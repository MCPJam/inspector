import { useMemo, useState } from "react";
import { Braces, ListTree, ChevronRight } from "lucide-react";
import { FullPayloadPane } from "@/components/shared/full-payload-pane";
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
const compactRailTriggerClass =
  "h-8 w-fit flex-none justify-start rounded-md border-transparent px-2 text-xs font-medium text-muted-foreground shadow-none data-[state=active]:border-transparent data-[state=active]:bg-muted/60 data-[state=active]:text-foreground data-[state=active]:shadow-none dark:data-[state=active]:border-transparent dark:data-[state=active]:bg-muted/50 dark:data-[state=active]:text-foreground sm:w-full";
const viewTriggerClass = "h-[33px] flex-none rounded-none border-0 border-b-2 border-transparent px-2.5 text-xs shadow-none data-[state=active]:border-foreground data-[state=active]:bg-transparent data-[state=active]:shadow-none dark:data-[state=active]:border-foreground dark:data-[state=active]:bg-transparent";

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
            {hasPayload ? "This payload has no top-level keys." : "No saved JSON to show."}
          </div>
        )}
      </TabsContent>
      <TabsContent value="full" className="flex min-h-0 min-w-0 flex-none flex-col gap-2 data-[state=inactive]:hidden">
        <FullPayloadPane
          source={source}
          value={rawPayload}
          hasPayload={hasPayload}
          renderInline={(searchMatches) => (
            <JsonEditor
              value={rawPayload}
              viewOnly
              showLineNumbers
              collapsible={false}
              wrapLongLinesInView
              height="100%"
              searchMatches={searchMatches}
            />
          )}
        />
      </TabsContent>
    </Tabs>
  );
}
