import { Mountain } from "lucide-react";
import { useQuery } from "convex/react";
import { Badge } from "@mcpjam/design-system/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import { useAppNavigate } from "@/lib/app-navigation";
import { formatDate } from "@/lib/utils";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import {
  getClimb,
  getProjectServers,
  listClimbs,
  type ClimbDoc,
  type ClimbListItem,
} from "./climb-api";
import { previewClimbPath, roundsLabel, runPath } from "./climb-format";

export const STATE_WORD: Record<ClimbDoc["state"], string> = {
  ready: "Ready",
  running: "Running",
  stopped: "Stopped",
};

function ClimbRow({
  climb,
  server,
  preview,
}: {
  climb: ClimbListItem;
  server?: string;
  preview?: boolean;
}) {
  const navigate = useAppNavigate();
  // The list counts the rounds; only an older backend leaves it to the climb itself.
  const detail = useQuery(
    getClimb,
    climb.changeRounds === undefined ? { climbId: climb._id } : "skip",
  );
  const changes =
    climb.changeRounds ??
    detail?.rounds.filter((r) => r.kind === "change").length;
  const open = () => navigate(preview
    ? previewClimbPath(climb.projectId, climb._id, undefined, climb.suiteId)
    : `/climbs/${climb._id}`);
  const baseline = runPath(climb, climb.baselineRunId, preview);
  return (
    <TableRow
      className="cursor-pointer"
      tabIndex={0}
      onClick={open}
      onKeyDown={(e) =>
        e.target === e.currentTarget && e.key === "Enter" && open()
      }
    >
      {/* Two climbs of one server and run differ in what they climb for. */}
      <TableCell className="whitespace-normal">
        <div className="font-medium">{server ?? "Unknown server"}</div>
        {climb.targets.length > 0 ? (
          <div className="line-clamp-2 text-xs text-muted-foreground">
            For {climb.targets.map((t) => t.title).join(" · ")}
          </div>
        ) : null}
      </TableCell>
      <TableCell>
        <a
          href={baseline}
          className="underline-offset-2 hover:underline"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            navigate(baseline);
          }}
        >
          {climb.baselineRunNumber === undefined
            ? "Baseline run"
            : `Run #${climb.baselineRunNumber}`}
        </a>
      </TableCell>
      <TableCell>
        {formatDate(new Date(climb.createdAt), "MMM d, HH:mm")}
      </TableCell>
      <TableCell>
        <Badge variant="outline">{STATE_WORD[climb.state]}</Badge>
      </TableCell>
      <TableCell>
        {changes === undefined ? "..." : roundsLabel(changes)}
      </TableCell>
      <TableCell>
        {climb.bestRound === undefined
          ? "None yet"
          : `Round ${climb.bestRound}`}
      </TableCell>
    </TableRow>
  );
}

export function ClimbList({
  projectId,
  preview,
  suiteId,
}: {
  projectId: string;
  preview?: boolean;
  suiteId?: string;
}) {
  const all = useQuery(listClimbs, { projectId });
  const climbs = preview
    ? all?.filter(
        (item) => item.projectId === projectId && item.suiteId === suiteId,
      )
    : all;
  const servers = useQuery(getProjectServers, { projectId });
  const nameOf = (id: string) => servers?.find((s) => s._id === id)?.name;

  if (climbs === undefined) {
    return (
      <div
        className="flex flex-col gap-2 p-6"
        role="status"
        aria-label="Loading climbs"
      >
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }
  const limited = preview && all?.length === 100;
  const historyNotice =
    "Only the 100 newest project experiments were checked. Open an older experiment from its direct link.";
  if (limited && climbs.length === 0) {
    return (
      <EmptyState
        icon={Mountain}
        title="Open older experiments from their direct links"
        description="None of the 100 newest project experiments belong to this Benchmark."
      />
    );
  }
  if (climbs.length === 0) {
    return (
      <EmptyState
        icon={Mountain}
        title={preview ? "No experiments yet" : "No climbs yet"}
        className={preview ? "py-12" : undefined}
        description={
          preview
            ? "Open a completed run in Benchmarks and choose Climb from this run to test changes on a mock server."
            : "Ask an agent to start one, or choose Climb from this run on a reviewed eval run."
        }
      />
    );
  }
  return (
    <div className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold tracking-tight">
        {preview ? "Experiments" : "Climbs"}
      </h1>
      {limited && (
        <p className="text-sm text-muted-foreground">{historyNotice}</p>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Server</TableHead>
            <TableHead>Baseline</TableHead>
            <TableHead>Started</TableHead>
            <TableHead>State</TableHead>
            <TableHead>Rounds</TableHead>
            <TableHead>Best round</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {climbs.map((c) => (
            <ClimbRow
              key={c._id}
              climb={c}
              server={nameOf(c.serverId)}
              preview={preview}
            />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
