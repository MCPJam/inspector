import { type ReactNode, useCallback, useId, useState } from "react";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@mcpjam/design-system/tabs";
import { cn } from "@mcpjam/design-system/cn";
import type {
  MultiModelCardStatus,
  MultiModelCardSummary,
} from "@/components/chat-v2/model-compare-card-header";
import type { PlaygroundClientResolution } from "@/lib/playground-client-columns";
import { resolveHostLogoByName } from "@/lib/host-logo";
import { getScenarioHostLogo } from "@/lib/scenario-client-style";

// After card and transcript padding, leave about 300px for the conversation.
const MIN_LANE_WIDTH = 344;
const GRID_GAP = 16;

type LaneStatus = MultiModelCardStatus | "loading" | "unavailable";

const laneStatus = {
  idle: { label: "Idle", color: "bg-muted-foreground" },
  ready: { label: "Complete", color: "bg-success" },
  running: {
    label: "Running",
    color: "bg-pending animate-pulse motion-reduce:animate-none",
  },
  error: { label: "Failed", color: "bg-destructive" },
  cancelled: { label: "Stopped", color: "bg-warning" },
  loading: { label: "Loading", color: "bg-pending" },
  unavailable: { label: "Unavailable", color: "bg-warning" },
} satisfies Record<LaneStatus, { label: string; color: string }>;

type CompareLane = {
  id: string;
  label: string;
  logoSrc?: string | null;
  status?: LaneStatus;
};

export function clientCompareLane(
  resolution: PlaygroundClientResolution,
  summaries: Record<string, MultiModelCardSummary>,
  theme: "light" | "dark",
): CompareLane {
  const ready = resolution.status === "ready";
  const client = ready ? resolution.column : resolution;
  const config = ready ? resolution.column.hostSnapshot : resolution.hostConfig;
  return {
    id: `host:${client.compareId}`,
    label: client.compareLabel,
    logoSrc: config
      ? getScenarioHostLogo(config.hostStyle, config.chatUiOverride, theme)
      : resolveHostLogoByName(client.compareLabel, theme),
    status: ready
      ? summaries[client.compareId]?.status
      : resolution.status === "loading"
        ? "loading"
        : "unavailable",
  };
}

type RenderPanel = (
  laneId: string,
  render: (active: boolean) => ReactNode,
) => ReactNode;

export function PlaygroundCompareLayout({
  lanes,
  selectedLaneId,
  onSelectLane,
  gridTestId,
  children,
}: {
  lanes: readonly CompareLane[];
  selectedLaneId: string | null;
  onSelectLane: (lane: string) => void;
  gridTestId: string;
  children: (renderPanel: RenderPanel) => ReactNode;
}) {
  const statusId = useId();
  const [width, setWidth] = useState(0);

  const gridRef = useCallback((grid: HTMLDivElement | null) => {
    if (!grid) return;
    const measure = () => {
      const availableWidth = grid.clientWidth;
      if (availableWidth > 0) setWidth(availableWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => observer.disconnect();
  }, []);

  const columns = Math.min(lanes.length, 3);
  const tabbed =
    columns > 1 &&
    width > 0 &&
    width < columns * MIN_LANE_WIDTH + (columns - 1) * GRID_GAP;
  const activeLaneId =
    lanes.find((lane) => lane.id === selectedLaneId)?.id ?? lanes[0]?.id ?? "";

  return (
    <Tabs
      value={activeLaneId}
      onValueChange={onSelectLane}
      className="min-h-64 min-w-0 flex-1 overflow-hidden px-4 py-4"
    >
      {tabbed && (
        <TabsList
          aria-label="Clients"
          className="w-full shrink-0 justify-start gap-1 overflow-x-auto border border-border"
        >
          {lanes.map((lane) => {
            const status = laneStatus[lane.status ?? "idle"];
            const descriptionId = `${statusId}-${lane.id}`;
            return (
              <TabsTrigger
                key={lane.id}
                value={lane.id}
                title={`${lane.label}: ${status.label}`}
                aria-label={lane.label}
                aria-describedby={descriptionId}
                className="@container min-w-[5.25rem] justify-start text-xs"
              >
                {lane.logoSrc && (
                  <img
                    src={lane.logoSrc}
                    alt=""
                    className="size-4 shrink-0 object-contain"
                  />
                )}
                <span
                  aria-hidden
                  className={cn("size-1.5 shrink-0 rounded-full", status.color)}
                />
                <span className="truncate">{lane.label}</span>
                <span
                  id={descriptionId}
                  className="sr-only @min-[10rem]:not-sr-only @min-[10rem]:ml-auto"
                >
                  {status.label}
                </span>
              </TabsTrigger>
            );
          })}
        </TabsList>
      )}
      <div
        ref={gridRef}
        data-testid={gridTestId}
        className={cn(
          "grid min-h-0 min-w-0 flex-1 auto-rows-[minmax(0,1fr)] gap-4",
          tabbed || columns <= 1
            ? "grid-cols-1"
            : columns === 2
              ? "grid-cols-2"
              : "grid-cols-3",
        )}
      >
        {children((laneId, render) => {
          const active = !tabbed || laneId === activeLaneId;
          // A hidden card still owns its stream, transcript and widget state.
          return (
            <TabsContent
              key={laneId}
              value={laneId}
              forceMount
              hidden={!active}
              {...(!tabbed && {
                role: undefined,
                "aria-labelledby": undefined,
                tabIndex: undefined,
              })}
              className="min-h-0 min-w-0 rounded-2xl focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {render(active)}
            </TabsContent>
          );
        })}
      </div>
    </Tabs>
  );
}
