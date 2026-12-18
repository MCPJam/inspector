import { useState, type ReactNode } from "react";
import type { UsePaginatedQueryResult } from "convex/react";
import { ChevronRight, Pencil, Plus } from "lucide-react";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@mcpjam/design-system/toggle-group";
import type { Goal, Persona, ScenarioHead } from "./authoring-api";
import { isSafeExternalLinkUrl } from "@/lib/safe-external-url";
import {
  BenchmarkEvidence,
  Observations,
  useCoverage,
} from "./coverage-evidence";

type Row = { persona?: Persona; goal: Goal; saved: ScenarioHead[] };
const unavailable = "Unavailable persona";
type Actions = {
  openEditor: (goalId: string, revisionId?: string) => void;
  edit: (persona: Persona, goal: Goal) => void;
  newGoal: (persona: Persona, variant?: "ghost") => ReactNode;
  profileLink: (persona: Persona) => ReactNode;
};

function goalLabel(goal: Goal) {
  return goal.name || goal.goal;
}

function GoalRow({
  row,
  status,
  actions,
  byGoal,
  profile,
  evidence,
  benchmarks,
  heading,
  missing,
}: {
  heading?: ReactNode;
  evidence?: ReturnType<typeof useCoverage>["results"][number];
  benchmarks: { id: string; name: string }[];
  missing: string;
  row: Row;
  status: UsePaginatedQueryResult<ScenarioHead>["status"];
  actions: Actions;
  byGoal: boolean;
  profile: boolean;
}) {
  const [expanded, setExpanded] = useState(profile);
  const { persona, goal, saved } = row;
  const { openEditor, edit, profileLink } = actions;
  const complete = status === "Exhausted";
  const toggle = () => setExpanded(!expanded);
  const add = (
    <Button
      size="sm"
      variant="outline"
      disabled={!persona || (!complete && !saved.length)}
      onClick={() => openEditor(goal._id)}
    >
      <Plus /> New Journey
    </Button>
  );
  const gap = goal.possibleGap && (
    <Badge variant="outline">Tool gap flagged</Badge>
  );
  const controls = (
    <>
      <span className="text-xs">
        {saved.length
          ? `${saved.length}${complete ? "" : "+"} ${complete && saved.length === 1 ? "Journey" : "Journeys"}`
          : complete
            ? "No Journey"
            : status === "CanLoadMore"
              ? "More to check"
              : "Checking Journeys…"}
      </span>

      {saved.length ? (
        <Button
          variant="link"
          className="h-auto px-0"
          size="sm"
          aria-expanded={expanded}
          onClick={toggle}
        >
          {expanded ? "Hide Journeys" : "View Journeys"}
        </Button>
      ) : (
        add
      )}
    </>
  );
  const detail = expanded && (
    <div className="mt-2 ml-3 space-y-3 border-l py-2 pl-4">
      {profile && goal.name && goal.name !== goal.goal && (
        <p className="wrap-anywhere">{goal.goal}</p>
      )}
      {goal.sources?.map(({ url, title }, index) =>
        isSafeExternalLinkUrl(url) ? (
          <a
            key={index}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="block text-xs underline wrap-anywhere"
          >
            {title || url}
          </a>
        ) : (
          <span key={index} className="block text-xs wrap-anywhere">
            {title && title !== url ? `${title}: ` : null}{url}
          </span>
        ),
      )}
      {saved.map((head) => (
        <Button
          key={head.scenarioId}
          variant="link"
          size="sm"
          className="flex h-auto w-full justify-start whitespace-normal px-0 text-left"
          onClick={() => openEditor(goal._id, head.revisionId)}
        >
          <span className="wrap-anywhere">{head.title}</span>
          <span className="shrink-0 text-xs text-muted-foreground">
            Revision {head.revision}
          </span>
          <ChevronRight />
        </Button>
      ))}
      {persona && (
        <div className="flex flex-wrap gap-2">
          {saved.length > 0 && add}
          <Button size="sm" variant="ghost" onClick={() => edit(persona, goal)}>
            <Pencil /> Edit goal
          </Button>
        </div>
      )}
    </div>
  );
  const toggleButton = (
    <Button
      variant="ghost"
      size="sm"
      className="h-auto min-w-0 justify-start px-1 whitespace-normal text-left"
      onClick={toggle}
      aria-expanded={expanded}
      aria-label={
        byGoal
          ? `Show details for ${persona?.name ?? unavailable}: ${goalLabel(goal)}`
          : undefined
      }
    >
      <ChevronRight className={expanded ? "rotate-90" : undefined} />
      {!byGoal && <span className="wrap-anywhere">{goalLabel(goal)}</span>}
    </Button>
  );
  if (profile)
    return (
      <div className="py-2 text-sm">
        <div className="grid items-center gap-2 @2xl:grid-cols-[minmax(0,1fr)_140px_120px_142px]">
          {toggleButton}
          <div className="text-xs text-muted-foreground">
            {gap || "Tool support unreviewed"}
          </div>
          {controls}
        </div>
        {detail}
      </div>
    );
  return (
    <>
      <tr className="grid grid-cols-3 items-start gap-2 border-b py-3 align-top @2xl:table-row">
        <th
          scope="row"
          className="col-span-full space-y-1 text-left text-sm font-normal @2xl:sticky @2xl:left-0 @2xl:bg-background @2xl:py-3 @2xl:pr-3"
        >
          {heading}
          <div className="flex items-center gap-1">
            {toggleButton}
            {byGoal && (persona ? profileLink(persona) : unavailable)}
          </div>
          {goal.name && goal.name !== goal.goal && (
            <p className="pl-7 text-xs text-muted-foreground wrap-anywhere">
              {goal.goal}
            </p>
          )}
          {gap}
          {!evidence && (
            <p className="text-xs text-muted-foreground">{missing}</p>
          )}
        </th>
        {(["ui", "api", "mcp"] as const).map((surface) => (
          <td key={surface} className="@2xl:p-3">
            <span className="block font-medium @2xl:hidden">
              {surface.toUpperCase()}
            </span>
            {evidence ? <Observations items={evidence[surface]} /> : "—"}
          </td>
        ))}
        <td className="col-span-full @2xl:p-3">
          <div className="flex items-center gap-2 @2xl:flex-col @2xl:items-start @2xl:gap-1">
            {controls}
          </div>
        </td>
        {benchmarks.map(({ id, name }) => {
          const results = evidence?.results.filter((r) => r.benchmarkId === id);
          return (
            <td
              key={id}
              className="col-span-full flex justify-between gap-2 border-t pt-2 @2xl:table-cell @2xl:border-t-0 @2xl:border-l @2xl:p-3"
            >
              <span className="font-medium wrap-anywhere @2xl:hidden">
                {name}
              </span>
              <div className="space-y-2">
                {results?.length
                  ? results.map((result, index) => (
                      <BenchmarkEvidence
                        key={[
                          result.revisionId,
                          result.environmentId,
                          result.iterations[0]?.runId,
                          index,
                        ].join(":")}
                        result={result}
                        head={saved.find(
                          (h) => h.scenarioId === result.journeyId,
                        )}
                      />
                    ))
                  : evidence
                    ? "Unknown"
                    : "—"}
              </div>
            </td>
          );
        })}
      </tr>
      {detail && (
        <tr className="block @2xl:table-row">
          <td
            className="block pb-3 @2xl:table-cell"
            colSpan={5 + benchmarks.length}
          >
            {detail}
          </td>
        </tr>
      )}
    </>
  );
}

export type CoverageData = {
  personas: Persona[];
  goals: Goal[];
  scenarios: Pick<UsePaginatedQueryResult<ScenarioHead>, "results" | "status" | "loadMore">;
};

export function GoalCoverage({
  projectId,
  benchmarkIds = [],
  personas,
  goals,
  scenarios,
  actions,
  profile,
  byGoal,
  picker,
  gaps,
  query,
  setFilter,
}: CoverageData & {
  projectId?: string;
  benchmarkIds?: string[];
  picker?: ReactNode;
  actions: Actions;
  profile?: Persona;
  byGoal: boolean;
  gaps: boolean;
  query: string;
  setFilter: (key: "by" | "gaps" | "q", value?: string) => void;
}) {
  const people = new Map(personas.map((p) => [p._id, p]));
  const coverage = useCoverage(profile ? undefined : projectId, benchmarkIds);
  const names = new Map(
    coverage.results.flatMap((row) =>
      row.results.map((r) => [r.benchmarkId, r.benchmarkName] as const),
    ),
  );
  const benchmarks = benchmarkIds.map((id, index) => ({
    id,
    name: names.get(id) ?? `Benchmark ${index + 1}`,
  }));
  const goalsById = new Map(goals.map((goal) => [goal._id, goal]));
  function toggleFilter(
    key: "by" | "gaps",
    label: string,
    active: boolean,
    off: string,
    on: string,
  ) {
    const enabled = key === "by" ? "persona" : "1";
    return (
      <ToggleGroup
        type="single"
        size="sm"
        variant="outline"
        aria-label={label}
        value={active ? enabled : "off"}
        onValueChange={(value) =>
          value && setFilter(key, value === enabled ? value : undefined)
        }
      >
        <ToggleGroupItem className="flex-none" value="off">
          {off}
        </ToggleGroupItem>
        <ToggleGroupItem className="flex-none" value={enabled}>
          {on}
        </ToggleGroupItem>
      </ToggleGroup>
    );
  }
  const { status, results: heads } = scenarios;
  const complete = status === "Exhausted";
  const load = !complete && (
    <Button
      variant="outline"
      size="sm"
      disabled={status !== "CanLoadMore"}
      onClick={() => scenarios.loadMore(50)}
    >
      {status === "CanLoadMore" ? "Load more Journeys" : "Loading Journeys…"}
    </Button>
  );
  const journeys = new Map<string, ScenarioHead[]>();
  for (const head of heads) {
    const list = journeys.get(head.journeyId) ?? [];
    list.push(head);
    journeys.set(head.journeyId, list);
  }
  const groups = new Map<string, Row[]>();
  for (const goal of goals) {
    const persona = people.get(goal.personaRefId);
    if (profile && profile._id !== goal.personaRefId) continue;
    const saved = journeys.get(goal._id) ?? [];
    const evidence = coverage.byId.get(goal._id);
    const possibleGap = evidence && [...evidence.ui, ...evidence.api, ...evidence.mcp]
      .some((item) => item.status === "possibleGap");
    if (gaps && !goal.possibleGap && !possibleGap && (!complete || saved.length)) continue;
    if (
      !profile &&
      ![persona?.name ?? unavailable, goal.name, goal.goal]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase())
    )
      continue;
    const key = byGoal ? evidence?.projectGoalId ?? goal._id : goal.personaRefId;
    const rows = groups.get(key) ?? [];
    rows.push({ persona, goal, saved });
    groups.set(key, rows);
  }
  return (
    <div className="@container space-y-5">
      {profile ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">Goals</h3>
          {load}
          {actions.newGoal(profile)}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          {toggleFilter("by", "Group goals", !byGoal, "By goal", "By persona")}
          {picker}
          {coverage.status === "CanLoadMore" && (
            <Button variant="outline" size="sm" onClick={() => coverage.loadMore(25)}>
              Load more evidence
            </Button>
          )}
          {toggleFilter("gaps", "Filter goals", gaps, "All", "Gaps")}
          {load}
          <Input
            className="@2xl:ml-auto @2xl:w-60"
            type="search"
            aria-label="Search goals or personas"
            placeholder="Search goals or personas"
            value={query}
            onChange={(event) => setFilter("q", event.target.value)}
          />
        </div>
      )}
      {profile
        ? Array.from(groups.values())
            .flat()
            .map((row) => (
              <GoalRow
                key={row.goal._id}
                row={row}
                profile
                byGoal={false}
                actions={actions}
                status={status}
                benchmarks={[]}
                missing=""
              />
            ))
        : groups.size > 0 && (
            <div
              className="max-w-full overflow-x-auto"
              tabIndex={0}
              role="region"
              aria-label="Goal coverage"
            >
              <table
                className="block w-full text-left text-xs @2xl:table"
                aria-label="Coverage by goal"
              >
                <thead className="hidden border-b text-muted-foreground @2xl:table-header-group">
                  <tr>
                    <th
                      scope="col"
                      className="sticky left-0 min-w-56 bg-background py-3 font-medium"
                    >
                      {byGoal ? "Goal / persona" : "Persona / goal"}
                    </th>
                    {["UI", "API", "MCP", "Journeys"].map((label) => (
                      <th
                        scope="col"
                        key={label}
                        className={
                          label === "Journeys"
                            ? "w-36 min-w-36 p-3 font-medium"
                            : "w-24 min-w-22 p-3 font-medium"
                        }
                      >
                        {label}
                      </th>
                    ))}
                    {benchmarks.map(({ id, name }) => (
                      <th
                        key={id}
                        scope="col"
                        className="w-40 min-w-36 border-l p-3 font-medium text-foreground wrap-anywhere"
                      >
                        {name}
                      </th>
                    ))}
                  </tr>
                </thead>
                {Array.from(groups, ([key, rows]) => {
                  const person = rows[0].persona;
                  const heading = (
                    <h3 className="flex items-center justify-between gap-2 font-medium wrap-anywhere">
                      {byGoal
                        ? goalLabel(goalsById.get(key) ?? rows[0].goal)
                        : person
                          ? actions.profileLink(person)
                          : unavailable}
                      {!byGoal && person && actions.newGoal(person, "ghost")}
                    </h3>
                  );
                  return (
                    <tbody key={key} className="block @2xl:table-row-group">
                      {rows.map((row, i) => (
                        <GoalRow
                          key={row.goal._id}
                          heading={i === 0 && heading}
                          row={row}
                          evidence={coverage.byId.get(row.goal._id)}
                          benchmarks={benchmarks}
                          status={status}
                          actions={actions}
                          byGoal={byGoal}
                          profile={false}
                          missing={
                            coverage.status === "CanLoadMore"
                              ? "Load more evidence to see this goal."
                              : coverage.status === "Exhausted"
                                ? "No evidence returned for this goal. Refresh Coverage to check again."
                                : "Loading evidence…"
                          }
                        />
                      ))}
                    </tbody>
                  );
                })}
              </table>
            </div>
          )}
      {!groups.size && (
        <p className="text-sm text-muted-foreground">
          {profile || !goals.length
            ? "No goals yet. Add a goal to describe what this person wants to do."
            : gaps && !complete
              ? status === "CanLoadMore"
                ? "Load all Journeys to check for gaps."
                : "Checking Journeys…"
              : gaps && coverage.status !== "Exhausted"
                ? coverage.status === "CanLoadMore"
                  ? "Load more evidence to check for gaps."
                  : "Checking evidence…"
              : query
                ? "No goals match this search."
                : "No known gaps."}
        </p>
      )}
    </div>
  );
}
