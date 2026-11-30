import { type ReactNode, useCallback, useId, useState } from "react";
import {
  Circle,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CircleStop,
  LoaderCircle,
  type LucideIcon,
} from "lucide-react";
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
  idle: { label: "Idle", icon: Circle, color: "text-muted-foreground" },
  ready: { label: "Complete", icon: CircleCheck, color: "text-success" },
  running: {
    label: "Running",
    icon: LoaderCircle,
    color: "text-pending motion-safe:animate-spin",
  },
  error: { label: "Failed", icon: CircleAlert, color: "text-destructive" },
  cancelled: { label: "Stopped", icon: CircleStop, color: "text-warning" },
  loading: {
    label: "Loading",
    icon: LoaderCircle,
    color: "text-pending motion-safe:animate-spin",
  },
  unavailable: { label: "Unavailable", icon: CircleHelp, color: "text-warning" },
} satisfies Record<
  LaneStatus,
  { label: string; icon: LucideIcon; color: string }
>;

// Radix derives DOM IDs from tab values; model aliases can contain spaces.
const tabValue = (laneId: string) => laneId.replace(/[%\s]/g, encodeURIComponent);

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
      value={tabValue(activeLaneId)}
      onValueChange={(value) => onSelectLane(decodeURIComponent(value))}
      className="min-h-64 min-w-0 flex-1 overflow-hidden px-4 py-4"
    >
      {tabbed && (
        <TabsList
          aria-label="Clients"
          className="w-full shrink-0 justify-start gap-1 overflow-x-auto border border-border"
        >
          {lanes.map((lane) => {
            const {
              label,
              icon: StatusIcon,
              color,
            } = laneStatus[lane.status ?? "idle"];
            const value = tabValue(lane.id);
            const descriptionId = `${statusId}-${value}`;
            return (
              <TabsTrigger
                key={lane.id}
                value={value}
                title={`${lane.label}: ${label}`}
                aria-label={lane.label}
                aria-describedby={descriptionId}
                className="@container min-w-0 justify-start gap-1 px-1.5 text-xs"
              >
                <span className="relative inline-flex size-5 shrink-0 items-center">
                  {lane.logoSrc && (
                    <img
                      src={lane.logoSrc}
                      alt=""
                      className="size-4 object-contain"
                    />
                  )}
                  <StatusIcon
                    aria-hidden
                    className={cn(
                      "size-3",
                      lane.logoSrc &&
                        "absolute -right-0.5 bottom-0 rounded-full bg-muted",
                      color,
                    )}
                  />
                </span>
                <span className="min-w-0 truncate">{lane.label}</span>
                <span
                  id={descriptionId}
                  className="sr-only @min-[10rem]:not-sr-only @min-[10rem]:ml-auto"
                >
                  {label}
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
              value={tabValue(laneId)}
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
