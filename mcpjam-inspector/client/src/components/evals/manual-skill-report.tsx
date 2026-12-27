import { useSoftQuery } from "@/hooks/use-soft-query";
import { useState } from "react";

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

function observedCatalogs(report: Report) {
  return new Set(
    report.turns.map(({ skills }) =>
      JSON.stringify(
        skills
          .map(({ uri, manifestDigest }) =>
            JSON.stringify([uri, manifestDigest]),
          )
          .sort(),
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
  const before = observedCatalogs(base);
  const after = observedCatalogs(current);
  if (before.size !== 1 || after.size !== 1) {
    return "Skill revisions varied within a run. Compare runs with stable skill listings.";
  }
  return before.values().next().value === after.values().next().value
    ? "Same skill revisions"
    : "Skill revisions changed";
}

function SavedFiles({
  runId,
  serverId,
  turn,
}: {
  runId: string;
  serverId: string;
  turn: Report["turns"][number];
}) {
  const [open, setOpen] = useState(false);
  const { iterationId, turnIndex } = turn;
  const { data, error } = useSoftQuery<{
    skills: { uri: string; files: { uri: string; digest: string }[] }[];
    reads: { skillUri: string; uri: string; status: string; digest?: string }[];
  } | null>(
    "serverSkills:getEvalSkillEvidence",
    open ? { runId, iterationId, serverId, turnIndex } : "skip",
  );
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer">Saved files and reads</summary>
      {error || data === null ? (
        <p>Couldn’t load saved files. Reload the page to try again.</p>
      ) : !data ? (
        <p>Loading saved files…</p>
      ) : (
        data.skills.map((skill) => (
          <div key={skill.uri} className="break-all py-1">
            <p className="font-medium">{skill.uri}</p>
            {skill.files.map((file) => {
              const reads = data.reads.filter(
                (read) => read.skillUri === skill.uri && read.uri === file.uri,
              );
              return (
                <div key={file.uri} className="pl-3">
                  <p>
                    {file.uri} ·{" "}
                    {reads.length
                      ? reads.map((read) => read.status).join(", ")
                      : "No recorded read"}
                  </p>
                  <code className="text-muted-foreground">{file.digest}</code>
                </div>
              );
            })}
          </div>
        ))
      )}
    </details>
  );
}

function Observations({
  report,
  journeyRunId,
}: {
  report: Report;
  journeyRunId?: string;
}) {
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
          {journeyRunId && turn.skills.length > 0 && (
            <SavedFiles
              key={journeyRunId}
              runId={journeyRunId}
              serverId={report.serverId}
              turn={turn}
            />
          )}
        </div>
      ))}
      {report.truncated && <p>Only part of the saved evidence is shown.</p>}
    </>
  );
}

export function ManualSkillReport({
  runId,
  baseRunId,
  journey,
}: {
  runId: string;
  baseRunId?: string;
  journey?: boolean;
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
        <Observations
          report={current.data}
          journeyRunId={journey ? runId : undefined}
        />
      ) : (
        <p>No evidence available.</p>
      )}
    </section>
  );
}
