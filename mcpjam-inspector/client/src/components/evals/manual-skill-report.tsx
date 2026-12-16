import { useSoftQuery } from "@/hooks/use-soft-query";

type Skill = {
  uri: string;
  manifestDigest: string;
  delivery: "delivered" | "omitted" | "filtered";
  reads: number;
};
type Report = {
  suiteId: string;
  status: string;
  serverId: string;
  truncated: boolean;
  turns: {
    iterationId: string;
    turnIndex: number;
    serverName: string;
    discovery: "complete" | "partial" | "error";
    reason?: string;
    readsTruncated?: true;
    skills: Skill[];
  }[];
};

function revisions(report: Report) {
  return new Set(
    report.turns.flatMap((turn) =>
      turn.skills.map((skill) =>
        JSON.stringify([skill.uri, skill.manifestDigest]),
      ),
    ),
  );
}

export function compareManifests(base: Report, current: Report) {
  if (base.serverId !== current.serverId) return "Different servers";
  if (
    [base, current].some(
      (report) =>
        report.truncated ||
        !report.turns.length ||
        report.turns.some((turn) => turn.discovery !== "complete"),
    )
  )
    return "Incomplete evidence. Revisions can’t be compared.";
  const before = revisions(base);
  const after = revisions(current);
  return before.size === after.size &&
    [...before].every((key) => after.has(key))
    ? "Same skill revisions"
    : "Skill revisions changed";
}

function Observations({ report }: { report: Report }) {
  return (
    <>
      {!report.turns.length && <p>No listing recorded.</p>}
      {report.turns.map((turn) => (
        <div key={turn.iterationId + ":" + turn.turnIndex} className="py-1">
          <p className="font-medium">
            {turn.serverName} · Iteration …{turn.iterationId.slice(-6)} · Turn{" "}
            {turn.turnIndex + 1}
          </p>
          {turn.discovery !== "complete" ? (
            <p>
              {turn.reason || "Ungraded: the skill listing was incomplete."}
            </p>
          ) : !turn.skills.length ? (
            <p>No skills offered.</p>
          ) : null}
          {turn.readsTruncated && (
            <p>Read counts are incomplete. The recording limit was reached.</p>
          )}
          {turn.skills.map((skill) => (
            <p key={skill.uri} className="break-all">
              {skill.uri} ·{" "}
              <code title={skill.manifestDigest}>
                {skill.manifestDigest.slice(0, 12)}
              </code>
              <span className="text-muted-foreground">
                {" "}
                · Offered · {skill.delivery} · Verified reads: {skill.reads}
              </span>
            </p>
          ))}
        </div>
      ))}
      {report.truncated && <p>Only part of the saved evidence is shown.</p>}
    </>
  );
}

export function ManualSkillReport({
  runId,
  baseRunId,
}: {
  runId: string;
  baseRunId?: string;
}) {
  const query = "serverSkills:manualSkillReport";
  const current = useSoftQuery<Report | null>(query, { runId });
  const base = useSoftQuery<Report | null>(
    query,
    baseRunId ? { runId: baseRunId } : "skip",
  );
  if (!current.data && !base.data) return null;
  if (
    baseRunId &&
    (!current.data ||
      current.data.status !== "completed" ||
      (base.data &&
        (base.data.status !== "completed" ||
          current.data.suiteId !== base.data.suiteId)))
  )
    return null;
  return (
    <section className="max-h-48 shrink-0 overflow-auto border-b border-border bg-card px-4 py-3 text-xs">
      <h3 className="text-sm font-medium">
        Live server skills
        {base.data && current.data
          ? " · " + compareManifests(base.data, current.data)
          : ""}
      </h3>
      {baseRunId && <p className="mt-2 text-muted-foreground">Baseline</p>}
      {baseRunId &&
        (base.data ? (
          <Observations report={base.data} />
        ) : (
          <p>No baseline evidence available.</p>
        ))}
      {baseRunId && <p className="mt-2 text-muted-foreground">Selected run</p>}
      {current.data ? (
        <Observations report={current.data} />
      ) : (
        <p>No evidence available.</p>
      )}
    </section>
  );
}
