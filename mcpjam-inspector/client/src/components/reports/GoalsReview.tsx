/**
 * Checkpoint 2: which personas and goals the runs use, what they cover, and
 * how they run. The test-account question and drafted goals for features with
 * no MCP tool come first, each with a one-click answer.
 */
import { useState } from "react";
import { Badge } from "@mcpjam/design-system/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import {
  PersonaReviewChoice,
  PersonaReviewSummary,
  PersonaReviewWorkspace,
} from "@/components/swarms/new-swarm-persona-review";
import { PersonaPickerPopover } from "@/components/swarms/persona-picker-popover";
import { PersonaPixelAvatar } from "@/components/swarms/persona-pixel-avatar";
import { CheckpointGroup, DecisionItem } from "./decision-list";
import {
  coverageByFeature,
  removePersona,
  togglePersona,
  type GoalChoice,
  type GoalsDraft,
  type GoalsSummary,
  type ReportPersona,
} from "./goals-draft";
import { LaunchSettings } from "./LaunchSettings";
import type { ProjectPersona, ReportView } from "./report-api";
import { countOf } from "./report-format";
import { Prose, SectionHeading } from "./report-parts";
import { PERSONAS_SECTION } from "./report-status";

function featureNames(
  report: ReportView,
  featureIds: readonly string[],
): string {
  const features = report.inventory?.features ?? [];
  const names = [
    ...new Set(
      featureIds.map(
        (id) => features.find((feature) => feature.id === id)?.name ?? id,
      ),
    ),
  ];
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`
    : (names[0] ?? "a feature");
}

/** Which goals cover each feature on the MCP server. */
function CoverageMap({
  report,
  runnable,
}: {
  report: ReportView;
  runnable: GoalChoice[];
}) {
  const features = report.inventory?.features ?? [];
  if (!report.proposals) {
    return (
      <p
        className="text-sm text-muted-foreground"
        data-testid="coverage-unmatched"
      >
        Goals weren't matched to features for this report, so coverage isn't
        shown. The runs use the goals you choose below.
      </p>
    );
  }
  const rows = coverageByFeature(features, runnable);
  const { outcomeReason } = report.proposals;
  const nameKey = (name: string) => name.trim().toLowerCase();
  const onMcp = new Set(rows.map(({ feature }) => nameKey(feature.name)));
  const offMcp = new Set(
    features
      .map((feature) => nameKey(feature.name))
      .filter((name) => !onMcp.has(name)),
  ).size;
  return (
    <div className="space-y-2">
      {outcomeReason ? (
        <p
          className="text-sm text-muted-foreground"
          data-testid="coverage-not-drafted"
        >
          {outcomeReason} You can still choose the project's goals below.
        </p>
      ) : null}
      {rows.length > 0 ? (
        <div
          className="overflow-x-auto rounded-lg border border-border"
          data-testid="coverage-map"
        >
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="pl-3">
                  Feature on the MCP server
                </TableHead>
                <TableHead>Covered by</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map(({ feature, goals }) => (
                <TableRow key={feature.id} className="hover:bg-transparent">
                  <TableCell className="w-56 pl-3 align-top font-medium whitespace-normal">
                    {feature.name}
                  </TableCell>
                  <TableCell className="align-top whitespace-normal">
                    {goals.length === 0 ? (
                      <span className="text-sm text-muted-foreground">
                        Not covered
                      </span>
                    ) : (
                      <ul className="space-y-1">
                        {goals.map(({ persona, goal }) => (
                          <li
                            key={goal.key}
                            className="flex items-center gap-1.5 text-sm"
                          >
                            <PersonaPixelAvatar
                              seed={persona.key}
                              shapeIndex={persona.avatarShape}
                              paletteIndex={persona.avatarPalette}
                              size="sm"
                            />
                            <span className="min-w-0 text-foreground">
                              {goal.label}
                            </span>
                            {goal.draft ? (
                              <Badge variant="outline" className="font-normal">
                                New
                              </Badge>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          No feature in the inventory is on the MCP server.
        </p>
      )}
      {offMcp > 0 ? (
        <p className="text-xs text-muted-foreground">
          {offMcp === 1
            ? "1 feature isn't on the MCP server, so no goal tests it."
            : `${offMcp} features aren't on the MCP server, so no goal tests them.`}
        </p>
      ) : null}
    </div>
  );
}

function PersonaGroup({
  title,
  personas,
  active,
  onSelect,
}: {
  title: string;
  personas: ReportPersona[];
  active: string | undefined;
  onSelect: (key: string) => void;
}) {
  return (
    <div className="space-y-1">
      <p className="px-2 pt-1 text-xs text-muted-foreground">{title}</p>
      <ul className="space-y-0.5">
        {personas.map((persona) => (
          <PersonaReviewChoice
            key={persona.key}
            seed={persona.key}
            name={persona.name}
            role={persona.role}
            avatarShape={persona.avatarShape}
            avatarPalette={persona.avatarPalette}
            active={active === persona.key}
            disabled={false}
            onSelect={() => onSelect(persona.key)}
          />
        ))}
      </ul>
    </div>
  );
}

function PersonaChoices({
  report,
  draft,
  summary,
  proposed,
  projectPersonas,
  onDraft,
}: {
  report: ReportView;
  draft: GoalsDraft;
  summary: GoalsSummary;
  proposed: ReportPersona[];
  projectPersonas: ProjectPersona[] | undefined;
  onDraft: (next: GoalsDraft) => void;
}) {
  const personas = summary.personas;
  const [active, setActive] = useState<string>();
  const [pickerOpen, setPickerOpen] = useState(false);
  const shown =
    personas.find((persona) => persona.key === active) ?? personas[0];
  const drafted = personas.filter((persona) => !persona.personaId);
  const fromProject = personas.filter((persona) => persona.personaId);
  const picker = (
    <PersonaPickerPopover
      personas={projectPersonas ?? []}
      open={pickerOpen}
      onOpenChange={setPickerOpen}
      mode={{
        kind: "toggle",
        selectedIds: fromProject.flatMap((persona) =>
          persona.personaId ? [persona.personaId] : [],
        ),
        onToggle: (personaId) =>
          onDraft(togglePersona(draft, personaId, proposed)),
      }}
      groupLabel="Project personas"
      triggerLabel="Choose project personas"
      triggerSize="sm"
      triggerVariant="outline"
      triggerTestId="choose-project-personas"
    />
  );
  if (!shown) {
    return (
      <div className="space-y-3 rounded-lg border border-dashed border-border p-4 text-sm">
        <p className="text-muted-foreground">
          No personas yet. Choose personas saved in this project; the runs use
          their goals.
        </p>
        {picker}
      </div>
    );
  }
  const goals = shown.goals
    .filter((goal) => draft.goalDecisions[goal.key] !== "drop")
    .map((goal) => ({
      key: goal.key,
      label: goal.draft ? `${goal.label} (new)` : goal.label,
    }));
  const draftedFor = shown.goals.flatMap((goal) =>
    goal.draft ? goal.featureIds : [],
  );
  return (
    <PersonaReviewWorkspace
      ariaLabel="Report personas"
      choices={
        <div className="space-y-3">
          {drafted.length > 0 ? (
            <PersonaGroup
              title="Drafted for this report"
              personas={drafted}
              active={shown.key}
              onSelect={setActive}
            />
          ) : null}
          {fromProject.length > 0 ? (
            <PersonaGroup
              title="From the project"
              personas={fromProject}
              active={shown.key}
              onSelect={setActive}
            />
          ) : null}
          <div className="px-1 pt-1">{picker}</div>
        </div>
      }
      details={
        <PersonaReviewSummary
          seed={shown.key}
          name={shown.name}
          role={shown.role}
          context={shown.context}
          avatarShape={shown.avatarShape}
          avatarPalette={shown.avatarPalette}
          goals={goals}
          readOnly
          editLabel={`View ${shown.name}`}
          removeLabel={`Remove ${shown.name} from this report`}
          onRemove={() => {
            onDraft(removePersona(draft, shown));
            setActive(undefined);
          }}
        />
      }
      conversations={
        <p className="text-xs text-muted-foreground">
          {!shown.personaId
            ? `Drafted for ${featureNames(report, draftedFor)}, which no project goal covers. Approving saves this persona and its goals to the project.`
            : draftedFor.length > 0
              ? `Saved in this project. Goals marked new are drafted for ${featureNames(report, draftedFor)}; approving saves them.`
              : "Saved in this project."}
        </p>
      }
    />
  );
}

export function GoalsReview({
  report,
  projectId,
  draft,
  summary,
  proposed,
  projectPersonas,
  onDraft,
  onTestAccount,
}: {
  report: ReportView;
  projectId: string;
  draft: GoalsDraft;
  summary: GoalsSummary;
  proposed: ReportPersona[];
  projectPersonas: ProjectPersona[] | undefined;
  onDraft: (next: GoalsDraft) => void;
  onTestAccount: (answer: GoalsDraft["testAccount"]) => void;
}) {
  const setGoal = (key: string, value: "keep" | "drop" | undefined) => {
    const goalDecisions = { ...draft.goalDecisions };
    if (value) goalDecisions[key] = value;
    else delete goalDecisions[key];
    onDraft({ ...draft, goalDecisions });
  };
  const drafted = summary.personas.filter(
    (persona) => !persona.personaId,
  ).length;
  const running = new Set(summary.runnable.map(({ persona }) => persona.key))
    .size;
  return (
    <section className="space-y-6" data-testid="goals-review">
      <div className="space-y-3">
        <SectionHeading
          n={PERSONAS_SECTION}
          title="Personas and goals"
          status="In review"
        />
        <Prose>
          {summary.personas.length > 0
            ? `The runs use ${countOf(running, "persona")} with ${countOf(summary.runnable.length, "goal")}.`
            : "Choose the personas the runs use. Each one runs its saved goals."}
          {drafted > 0
            ? ` MCPJam drafted ${countOf(drafted, "persona")} for features no project goal covers.`
            : null}
        </Prose>
      </div>

      <CheckpointGroup
        title={summary.pending > 0 ? "Needs a decision" : "Decisions"}
        count={summary.pending || undefined}
        testId="goals-decisions"
      >
        <div className="space-y-2">
          <DecisionItem
            testId="decide-test-account"
            title={`Is the ${report.productName} account a test account?`}
            value={draft.testAccount}
            options={[
              { value: "yes", label: "Yes" },
              { value: "no", label: "No" },
            ]}
            onChange={onTestAccount}
            decidedText={(value) =>
              value === "yes"
                ? "Yes, a test account"
                : "No, not a test account. The report says so."
            }
          >
            Sessions create and change records as the account this server signs
            in with. The report states your answer.
          </DecisionItem>
          {summary.flagged.map(({ persona, goal }) => (
            <DecisionItem
              key={goal.key}
              testId={`decide-goal-${goal.key}`}
              title={`${persona.name}: “${goal.label}”`}
              label={`Keep or drop ${persona.name}'s goal`}
              value={draft.goalDecisions[goal.key]}
              options={[
                { value: "keep", label: "Keep" },
                { value: "drop", label: "Drop" },
              ]}
              onChange={(value) => setGoal(goal.key, value)}
              decidedText={(value) =>
                value === "keep"
                  ? "Kept. The report shows how clients handle the missing tool."
                  : "Dropped from this report"
              }
            >
              Drafted for {featureNames(report, goal.featureIds)}, which the
              server has no MCP tool for.
            </DecisionItem>
          ))}
        </div>
      </CheckpointGroup>

      <CheckpointGroup title="Features covered" testId="goals-coverage">
        <CoverageMap report={report} runnable={summary.runnable} />
      </CheckpointGroup>

      <CheckpointGroup
        title="Personas and goals"
        count={summary.personas.length}
        hint={
          drafted > 0
            ? "Drafts you approve are saved to the project."
            : undefined
        }
        testId="goals-personas"
      >
        <PersonaChoices
          report={report}
          draft={draft}
          summary={summary}
          proposed={proposed}
          projectPersonas={projectPersonas}
          onDraft={onDraft}
        />
      </CheckpointGroup>

      <CheckpointGroup title="How the runs go" testId="goals-launch">
        <LaunchSettings
          projectId={projectId}
          draft={draft}
          summary={summary}
          onChange={(patch) => onDraft({ ...draft, ...patch })}
        />
      </CheckpointGroup>
    </section>
  );
}
