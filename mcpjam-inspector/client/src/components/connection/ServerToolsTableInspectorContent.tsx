import { useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { Streamdown, type StreamdownProps } from "streamdown";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@mcpjam/design-system/tabs";
import type { ListToolsResultWithMetadata } from "@/lib/apis/mcp-tools-api";
import {
  formatJsonValue,
  hasEntries,
  JsonEntries,
  metadataForTool,
  SchemaSummary,
} from "./ServerToolsTableInspectorDetails";
import { CopyValueButton } from "./shared/CopyValueButton";

const EMPTY_TOOLS: ListToolsResultWithMetadata["tools"] = [];
const DESCRIPTION_MARKDOWN_COMPONENTS: NonNullable<
  StreamdownProps["components"]
> = {
  img: ({ alt, src }) => (
    <span className="break-all text-xs text-muted-foreground">
      {alt || "Image"}
      {src ? ` (${src})` : ""}
    </span>
  ),
};

interface ServerToolsTableInspectorContentProps {
  toolsData: ListToolsResultWithMetadata | null;
}

type ToolFilter = "all" | "annotations" | "metadata";
type DetailView = "summary" | "description" | "annotations" | "metadata";

const FILTERS: { value: ToolFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "annotations", label: "With annotations" },
  { value: "metadata", label: "With metadata" },
];

const DETAIL_VIEWS: { value: DetailView; label: string }[] = [
  { value: "summary", label: "Summary" },
  { value: "description", label: "Description" },
  { value: "annotations", label: "Annotations" },
  { value: "metadata", label: "Metadata" },
];

function isDetailView(value: string): value is DetailView {
  return DETAIL_VIEWS.some((view) => view.value === value);
}

function descriptionUsesMarkdown(description: string): boolean {
  return (
    /(^|\n)\s{0,3}(#{1,6}\s|[-*+]\s|\d+\.\s|>|```|~~~)/.test(description) ||
    /[*_`~[\]]/.test(description) ||
    /<\/?[A-Za-z][^>]*>/.test(description)
  );
}

function ToolDescription({ description }: { description: string }) {
  const markdown = descriptionUsesMarkdown(description);

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <CopyValueButton value={description} subject="description" />
      </div>
      {markdown ? (
        <div className="mcpjam-chat-markdown [overflow-wrap:anywhere] text-sm">
          <Streamdown components={DESCRIPTION_MARKDOWN_COMPONENTS}>
            {description}
          </Streamdown>
        </div>
      ) : (
        <p className="whitespace-pre-wrap break-words text-sm">{description}</p>
      )}
      {markdown ? (
        <details className="border-t border-border/60 pt-3">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
            Raw description
          </summary>
          <pre
            data-testid="tool-description"
            className="mt-2 max-w-full whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 font-mono text-xs"
          >
            {description}
          </pre>
        </details>
      ) : null}
    </div>
  );
}

export function ServerToolsTableInspectorContent({
  toolsData,
}: ServerToolsTableInspectorContentProps) {
  const tools = toolsData?.tools ?? EMPTY_TOOLS;
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ToolFilter>("all");
  const [selectedName, setSelectedName] = useState<string | null>(
    tools[0]?.name ?? null,
  );
  const [detailView, setDetailView] = useState<DetailView>("summary");
  const optionRefs = useRef(new Map<string, HTMLButtonElement>());

  const visibleTools = useMemo(() => {
    const query = search.trim().toLowerCase();
    return tools.filter((tool) => {
      const metadata = metadataForTool(tool, toolsData);
      const description =
        typeof tool.description === "string" ? tool.description : "";
      const matchesSearch =
        query.length === 0 ||
        tool.name.toLowerCase().includes(query) ||
        description.toLowerCase().includes(query);
      const matchesFilter =
        filter === "all" ||
        (filter === "annotations" && hasEntries(tool.annotations)) ||
        (filter === "metadata" && hasEntries(metadata));
      return matchesSearch && matchesFilter;
    });
  }, [filter, search, tools, toolsData]);

  const selectedTool =
    visibleTools.find((tool) => tool.name === selectedName) ??
    visibleTools[0] ??
    null;
  if (selectedName !== (selectedTool?.name ?? null)) {
    setSelectedName(selectedTool?.name ?? null);
  }
  const selectedMetadata = selectedTool
    ? metadataForTool(selectedTool, toolsData)
    : undefined;

  function handleOptionKeyDown(
    event: KeyboardEvent<HTMLButtonElement>,
    index: number,
  ) {
    const lastIndex = visibleTools.length - 1;
    let nextIndex: number;
    switch (event.key) {
      case "ArrowDown":
        nextIndex = Math.min(lastIndex, index + 1);
        break;
      case "ArrowUp":
        nextIndex = Math.max(0, index - 1);
        break;
      case "Home":
        nextIndex = 0;
        break;
      case "End":
        nextIndex = lastIndex;
        break;
      default:
        return;
    }
    event.preventDefault();
    const nextTool = visibleTools[nextIndex];
    if (!nextTool) return;
    setSelectedName(nextTool.name);
    optionRefs.current.get(nextTool.name)?.focus();
  }

  return (
    <div
      data-testid="server-tools-table-inspector"
      className="grid h-full min-h-0 min-w-0 grid-cols-1 grid-rows-[minmax(8rem,0.72fr)_minmax(0,1fr)] gap-4 min-[640px]:grid-cols-[240px_minmax(0,1fr)] min-[640px]:grid-rows-1 max-[639px]:h-auto max-[639px]:grid-rows-[minmax(12rem,auto)_minmax(16rem,auto)]"
    >
      <section className="flex min-h-0 min-w-0 flex-col border-b border-border/70 pb-3 min-[640px]:border-b-0 min-[640px]:border-r min-[640px]:pb-0 min-[640px]:pr-4">
        <div className="shrink-0 space-y-2 pb-2">
          <Input
            type="search"
            aria-label="Search tools"
            placeholder="Search tools"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            className="h-8 text-xs"
          />
          <div
            role="group"
            aria-label="Filter tools"
            className="flex flex-wrap gap-1"
          >
            {FILTERS.map((option) => (
              <Button
                key={option.value}
                type="button"
                size="sm"
                variant={filter === option.value ? "secondary" : "ghost"}
                aria-pressed={filter === option.value}
                onClick={() => setFilter(option.value)}
                className="h-7 px-1.5 text-[11px]"
              >
                {option.label}
              </Button>
            ))}
          </div>
        </div>

        <div
          data-testid="tool-catalog-scroll"
          className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
        >
          <div
            role="listbox"
            aria-label="Tools"
            className="min-w-0 space-y-1 pr-2"
          >
            {tools.length === 0 ? (
              <p className="px-2 py-3 text-sm text-muted-foreground">
                No tools available
              </p>
            ) : visibleTools.length === 0 ? (
              <p className="px-2 py-3 text-sm text-muted-foreground">
                No tools match. Change the search or filter.
              </p>
            ) : (
              visibleTools.map((tool, index) => {
                const selected = selectedTool?.name === tool.name;
                const description =
                  typeof tool.description === "string"
                    ? tool.description.replace(/\s+/g, " ").trim()
                    : "";

                return (
                  <button
                    key={tool.name}
                    ref={(element) => {
                      if (element) optionRefs.current.set(tool.name, element);
                      else optionRefs.current.delete(tool.name);
                    }}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => setSelectedName(tool.name)}
                    onKeyDown={(event) => handleOptionKeyDown(event, index)}
                    className={`w-full rounded-md border px-2.5 py-2 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
                      selected
                        ? "border-primary/30 bg-primary/10"
                        : "border-transparent hover:bg-muted/60"
                    }`}
                  >
                    <span className="block truncate text-sm font-medium">
                      {tool.name}
                    </span>
                    <span className="mt-1 line-clamp-2 break-words text-xs text-muted-foreground">
                      {description || "No description provided."}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </section>

      <section className="flex min-h-0 min-w-0 flex-col">
        {selectedTool ? (
          <>
            <div className="flex min-h-10 shrink-0 items-center justify-between gap-2 border-b border-border/70 pb-2">
              <h2 className="min-w-0 truncate text-sm font-semibold">
                {selectedTool.name}
              </h2>
              {selectedMetadata?.write !== undefined && (
                <span
                  aria-label={`Declared server metadata write: ${formatJsonValue(selectedMetadata.write)}`}
                  title="Declared server metadata"
                  className="shrink-0 rounded bg-primary/10 px-2 py-0.5 text-xs uppercase text-primary"
                >
                  {Boolean(selectedMetadata.write) ? "WRITE" : "READ"}
                </span>
              )}
            </div>

            <Tabs
              value={detailView}
              onValueChange={(value) => {
                if (isDetailView(value)) setDetailView(value);
              }}
              className="flex min-h-0 flex-1 flex-col gap-2 pt-2"
            >
              <div className="min-w-0 w-full shrink-0 overflow-x-auto">
                <TabsList
                  aria-label="Tool detail views"
                  className="grid h-8 w-full shrink-0 grid-cols-4 p-0.5 max-[639px]:flex max-[639px]:w-max max-[639px]:min-w-full"
                >
                  {DETAIL_VIEWS.map((view) => (
                    <TabsTrigger
                      key={view.value}
                      value={view.value}
                      className="min-w-0 px-1 text-xs max-[639px]:min-w-max max-[639px]:flex-none max-[639px]:px-2"
                    >
                      {view.label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </div>

              <TabsContent
                value="summary"
                data-testid="tool-details-scroll"
                className="min-h-0 flex-1 overflow-y-auto pr-1"
              >
                <SchemaSummary schema={selectedTool.inputSchema} />
              </TabsContent>

              <TabsContent
                value="description"
                data-testid="tool-details-scroll"
                className="min-h-0 flex-1 overflow-y-auto pr-1"
              >
                {typeof selectedTool.description === "string" ? (
                  <ToolDescription description={selectedTool.description} />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No description is provided.
                  </p>
                )}
              </TabsContent>

              <TabsContent
                value="annotations"
                data-testid="tool-details-scroll"
                className="min-h-0 flex-1 overflow-y-auto pr-1"
              >
                <JsonEntries
                  value={selectedTool.annotations}
                  emptyMessage="No annotations were provided for this tool."
                  testIdPrefix="annotations"
                />
              </TabsContent>

              <TabsContent
                value="metadata"
                data-testid="tool-details-scroll"
                className="min-h-0 flex-1 overflow-y-auto pr-1"
              >
                <JsonEntries
                  value={metadataForTool(selectedTool, toolsData)}
                  emptyMessage="No metadata was provided for this tool."
                  testIdPrefix="metadata"
                />
              </TabsContent>
            </Tabs>
          </>
        ) : (
          <div className="flex min-h-0 flex-1 items-center justify-center px-4 text-center text-sm text-muted-foreground">
            {tools.length === 0
              ? "No tool details to show."
              : "Change the search or filter to see tool details."}
          </div>
        )}
      </section>
    </div>
  );
}
