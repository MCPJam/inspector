import type {
  PlatformReport,
  PlatformReportDraftInput,
  PlatformReportPlanningGoals,
} from "@mcpjam/sdk/platform";
import { Button } from "@mcpjam/design-system/button";
import { Input } from "@mcpjam/design-system/input";
import { Textarea } from "@mcpjam/design-system/textarea";
import { newProposal, toggle, type Choices } from "./goals-model";
type Scope = PlatformReportPlanningGoals;
export function GoalsEditor({
  report,
  scope,
  choices,
  onChange,
}: {
  report: PlatformReport;
  scope: Scope;
  choices: Choices;
  onChange: (scope: Scope) => void;
}) {
  const features = report.inventory?.features ?? [];
  const drafts = scope.drafts ?? [];
  const setDrafts = (next: PlatformReportDraftInput[]) => onChange({ ...scope, drafts: next });
  const revise = (i: number, draft: PlatformReportDraftInput) =>
    setDrafts(drafts.map((d, j) => (j === i ? draft : d)));
  const missing = report.proposals?.uncoveredFeatureIds ?? [];
  const proposedIds = new Set(report.proposals?.goals.map((g) => g.goalId));
  return (
    <section>
      <h3>Saved personas and goals</h3>
      {choices.personas.map((persona) => {
        const goals = choices.goals.filter((g) => g.personaId === persona.id),
          included = scope.personaIds.includes(persona.id);
        return (
          <details key={persona.id} open={included || undefined}>
            <summary>
              {persona.name} <small>{persona.role}</small>
            </summary>
            <label className="report-check">
              <input
                type="checkbox"
                checked={included}
                onChange={() => {
                  const ids = goals.map((g) => g.id);
                  onChange({
                    ...scope,
                    personaIds: toggle(scope.personaIds, persona.id),
                    goalIds: included
                      ? scope.goalIds.filter((id) => !ids.includes(id))
                      : [...new Set([...scope.goalIds, ...ids.filter((id) => proposedIds.has(id))])],
                    drafts: included
                      ? drafts.filter(
                          (d) => !("personaId" in d.persona && d.persona.personaId === persona.id),
                        )
                      : drafts,
                  });
                }}
              />
              Include {persona.name}
            </label>
            {goals.map((g) => (
              <div key={g.id}>
                <label className="report-check">
                  <input
                    type="checkbox"
                    disabled={!included}
                    checked={scope.goalIds.includes(g.id)}
                    onChange={() => onChange({ ...scope, goalIds: toggle(scope.goalIds, g.id) })}
                  />
                  {g.name}
                </label>
                <p>{g.goal}</p>
                {(report.proposals?.goals.find((v) => v.goalId === g.id)?.featureIds ?? []).map((id) => (
                  <small key={id}>{features.find((f) => f.id === id)?.name ?? id} </small>
                ))}
                {included && (
                  <Button
                    variant="outline"
                    onClick={() =>
                      onChange({
                        ...scope,
                        goalIds: scope.goalIds.filter((id) => id !== g.id),
                        drafts: [
                          ...drafts,
                          {
                            ...newProposal(),
                            persona: { personaId: persona.id },
                            goal: { name: g.name, goal: g.goal },
                            featureIds:
                              report.proposals?.goals.find((v) => v.goalId === g.id)?.featureIds ?? [],
                          },
                        ],
                      })
                    }
                  >
                    Edit a copy of this goal
                  </Button>
                )}
              </div>
            ))}
          </details>
        );
      })}
      {!choices.personas.length && <p>No project personas are available.</p>}
      <h3>Proposed personas and goals</h3>
      {drafts.map((d, i) => (
        <fieldset key={d.draftId}>
          <legend>
            {"personaId" in d.persona
              ? (choices.personas.find((p) => "personaId" in d.persona && p.id === d.persona.personaId)
                  ?.name ?? "Project persona")
              : d.persona.name || "New persona"}
          </legend>
          {"name" in d.persona && (
            <>
              <label>
                Persona name
                <Input
                  value={d.persona.name}
                  onChange={(e) => {
                    if ("name" in d.persona)
                      revise(i, { ...d, persona: { ...d.persona, name: e.target.value } });
                  }}
                />
              </label>
              <label>
                Role
                <Input
                  value={d.persona.role}
                  onChange={(e) => {
                    if ("name" in d.persona)
                      revise(i, { ...d, persona: { ...d.persona, role: e.target.value } });
                  }}
                />
              </label>
            </>
          )}
          <label>
            Goal name
            <Input
              value={d.goal.name ?? ""}
              onChange={(e) => revise(i, { ...d, goal: { ...d.goal, name: e.target.value } })}
            />
          </label>
          <label>
            What should the persona accomplish?
            <Textarea
              value={d.goal.goal}
              onChange={(e) => revise(i, { ...d, goal: { ...d.goal, goal: e.target.value } })}
            />
          </label>
          <details>
            <summary>Features covered ({d.featureIds.length})</summary>
            {features.map((f) => (
              <label className="report-check" key={f.id}>
                <input
                  type="checkbox"
                  checked={d.featureIds.includes(f.id)}
                  onChange={() => revise(i, { ...d, featureIds: toggle(d.featureIds, f.id) })}
                />
                {f.name}
              </label>
            ))}
          </details>
          {d.noMcpTool && (
            <p>No matching MCP tool was found for this goal. Keep it if you want to test that gap.</p>
          )}
          <Button variant="outline" onClick={() => setDrafts(drafts.filter((_, j) => j !== i))}>
            Exclude proposed goal
          </Button>
        </fieldset>
      ))}
      {report.proposals?.drafts
        .filter((d) => !drafts.some((p) => d.draftId === p.draftId))
        .map((d) => (
          <Button key={d.draftId} variant="outline" onClick={() => setDrafts([...drafts, d])}>
            Restore {d.goal.name ?? d.persona.name}
          </Button>
        ))}
      <Button variant="outline" onClick={() => setDrafts([...drafts, newProposal()])}>
        Add persona and goal
      </Button>
      {missing.length > 0 && (
        <p>
          Features without a proposed goal:{" "}
          {missing.map((id) => features.find((f) => f.id === id)?.name ?? id).join(", ")}.
        </p>
      )}
    </section>
  );
}
