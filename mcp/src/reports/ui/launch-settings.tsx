import type { PlatformReportPlanningGoals } from "@mcpjam/sdk/platform";
import { Input } from "@mcpjam/design-system/input";
import { countNoun, scopeClients, toggle, scopeWorkload, type Choices } from "./goals-model";
export function LaunchSettings({
  plan,
  data,
  onChange,
  account,
  setAccount,
}: {
  plan: PlatformReportPlanningGoals;
  data: Choices;
  onChange: (p: PlatformReportPlanningGoals) => void;
  account: string;
  setAccount: (v: string) => void;
}) {
  const kind = plan.environmentIds ? "environments" : "hosts",
    ids = plan.environmentIds ?? plan.hostIds ?? [],
    count = scopeWorkload(plan);
  return (
    <section>
      <h3>Choose the run settings</h3>
      <label>
        Client source
        <select
          value={kind}
          onChange={(e) =>
            onChange(scopeClients(plan, e.target.value === "environments" ? "environments" : "hosts", []))
          }
        >
          <option value="hosts">Project clients</option>
          <option value="environments">Saved environments</option>
        </select>
      </label>
      {(kind === "hosts" ? data.hosts : data.environments).map((c) => (
        <label key={c.id} className="report-check">
          <input
            type="checkbox"
            checked={ids.includes(c.id)}
            onChange={() => onChange(scopeClients(plan, kind, toggle(ids, c.id)))}
          />
          {c.name}
        </label>
      ))}
      <label>
        Sessions per goal per client
        <select
          value={plan.sessionsPerGoal}
          onChange={(e) => onChange({ ...plan, sessionsPerGoal: Number(e.target.value) })}
        >
          {[1, 2, 3, 4, 5].map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
      </label>
      <label>
        Judge model
        <Input
          list="report-models"
          placeholder="Project default"
          value={plan.judgeModel ?? ""}
          onChange={(e) => {
            const { judgeModel, ...rest } = plan;
            onChange(e.target.value ? { ...rest, judgeModel: e.target.value } : rest);
          }}
        />
        <datalist id="report-models">
          {data.models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </datalist>
      </label>
      <p>
        <strong>{countNoun(count.sessions, "swarm session")}</strong> ({countNoun(count.goals, "goal")} ×{" "}
        {countNoun(plan.sessionsPerGoal, "session")} × {countNoun(count.clients, "client")}), plus one
        conformance run. Credit price is unknown.
      </p>
      <label>
        Is the connected account a test account?
        <select value={account} onChange={(e) => setAccount(e.target.value)}>
          <option value="">Choose an answer</option>
          <option value="yes">Yes, it is a test account</option>
          <option value="no">No, it is a live account</option>
        </select>
      </label>
      {account === "no" && (
        <p role="status">
          These sessions can write to the connected live account. Review the selected goals before approving.
        </p>
      )}
    </section>
  );
}
