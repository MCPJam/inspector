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
import { roundsLabel, runPath } from "./climb-format";

export const STATE_WORD: Record<ClimbDoc["state"], string> = {
  ready: "Ready",
  running: "Running",
  stopped: "Stopped",
};

function ClimbRow({
  climb,
  server,
}: {
  climb: ClimbListItem;
  server?: string;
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
  const open = () => navigate(`/climbs/${climb._id}`);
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
          href={runPath(climb.suiteId, climb.baselineRunId)}
          className="underline-offset-2 hover:underline"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            navigate(runPath(climb.suiteId, climb.baselineRunId));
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

export function ClimbList({ projectId }: { projectId: string }) {
  const climbs = useQuery(listClimbs, { projectId });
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
  if (climbs.length === 0) {
    return (
      <EmptyState
        icon={Mountain}
        title="No climbs yet"
        description="Ask an agent to start one, or choose Climb from this run on a reviewed eval run."
      />
    );
  }
  return (
    <div className="flex flex-col gap-4 p-6">
      <h1 className="text-xl font-semibold tracking-tight">Climbs</h1>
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
            <ClimbRow key={c._id} climb={c} server={nameOf(c.serverId)} />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
