import { useState, type ReactNode } from "react";
import type { UsePaginatedQueryResult } from "convex/react";
import { ChevronRight, Pencil, Plus, Target } from "lucide-react";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@mcpjam/design-system/toggle-group";
import type { Goal, Persona, ScenarioHead } from "./authoring-api";
import { CoverageEvidence, useCoverage } from "./coverage-evidence";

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

function GoalRow({ row, status, actions, byGoal, profile, evidence }: {
  evidence?: ReactNode;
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
  return (
    <div className="py-2 text-sm">
      <div className="grid items-center gap-2 @2xl:grid-cols-[minmax(0,1fr)_140px_120px_142px]">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="min-w-0 h-auto justify-start px-1 whitespace-normal text-left"
              onClick={toggle}
              aria-expanded={expanded}
              aria-label={
                byGoal
                  ? `Show details for ${persona?.name ?? unavailable}: ${goalLabel(goal)}`
                  : undefined
              }
            >
              <ChevronRight className={expanded ? "rotate-90" : undefined} />
              {!byGoal && (
                <span className="wrap-anywhere">{goalLabel(goal)}</span>
              )}
            </Button>
            {byGoal && (persona ? profileLink(persona) : unavailable)}
          </div>
          {byGoal && <p className="pl-8 text-xs wrap-anywhere">{goal.goal}</p>}
        </div>
        <div className="text-xs text-muted-foreground">
          {goal.possibleGap ? (
            <Badge variant="outline">Tool gap flagged</Badge>
          ) : (
            "Tool support unreviewed"
          )}
        </div>
        <span className="text-xs">
          {saved.length
            ? `${saved.length}${complete ? "" : "+"} ${complete && saved.length === 1 ? "Journey" : "Journeys"}`
            : complete
              ? "No Journey"
              : status === "CanLoadMore"
                ? "More to check"
                : "Checking Journeys…"}
        </span>
        <div className="flex @2xl:justify-end">
          {saved.length ? (
            <Button variant="ghost" size="sm" aria-expanded={expanded} onClick={toggle}>
              {expanded ? "Hide Journeys" : "View Journeys"}
            </Button>
          ) : (
            add
          )}
        </div>
      </div>
      {evidence}
      {expanded && (
        <div className="mt-2 ml-3 space-y-3 border-l py-2 pl-4">
          {!byGoal && goal.name && (
            <p className="whitespace-pre-wrap wrap-anywhere">{goal.goal}</p>
          )}
          {goal.sources?.map(({ url, title }, index) => (
            <a
              key={index}
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="block text-xs underline wrap-anywhere"
            >
              {title || url}
            </a>
          ))}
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
      )}
    </div>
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
      {Array.from(groups, ([key, rows]) => {
        const person = rows[0].persona;
        return (
          <section key={key}>
            {!profile && (
              <div className="grid items-center gap-2 border-b py-2 @2xl:grid-cols-[minmax(0,1fr)_140px_120px_142px]">
                <h3 className="flex min-w-0 items-center gap-2 text-sm font-medium">
                  {byGoal ? (
                    <>
                      <Target className="size-4 shrink-0" />
                      <span className="wrap-anywhere">
                        {goalLabel(goalsById.get(key) ?? rows[0].goal)}
                      </span>
                    </>
                  ) : person ? (
                    actions.profileLink(person)
                  ) : (
                    unavailable
                  )}
                </h3>
                {["MCP tool", "Coverage"].map((label) => (
                  <span
                    key={label}
                    className="hidden text-xs text-muted-foreground @2xl:block"
                  >
                    {label}
                  </span>
                ))}
                {!byGoal && person && actions.newGoal(person, "ghost")}
              </div>
            )}
            <div className="divide-y">
              {rows.map((row) => {
                const item = coverage.byId.get(row.goal._id);
                return (
                  <GoalRow
                    key={row.goal._id}
                    evidence={
                      !profile &&
                      projectId &&
                      (item ? (
                        <CoverageEvidence
                          row={item}
                          benchmarkIds={benchmarkIds}
                          saved={row.saved}
                        />
                      ) : (
                        <p className="pl-8 text-xs text-muted-foreground">
                          {coverage.status === "CanLoadMore"
                            ? "Load more evidence to see this goal."
                            : coverage.status === "Exhausted"
                              ? "No evidence returned for this goal. Refresh Coverage to check again."
                              : "Loading evidence…"}
                        </p>
                      ))
                    }
                    row={row}
                    status={status}
                    actions={actions}
                    byGoal={byGoal}
                    profile={!!profile}
                  />
                );
              })}
            </div>
          </section>
        );
      })}
      {!groups.size && (
        <p className="text-sm text-muted-foreground">
          {profile || !goals.length
            ? "No goals yet. Add a goal to describe what this person wants to do."
            : gaps && !complete
              ? status === "CanLoadMore"
                ? "Load all Journeys to check for gaps."
                : "Checking Journeys…"
              : query
                ? "No goals match this search."
                : "No known gaps."}
        </p>
      )}
    </div>
  );
}
