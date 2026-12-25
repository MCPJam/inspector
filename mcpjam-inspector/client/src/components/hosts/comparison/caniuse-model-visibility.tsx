import type { HostCompatCatalogHost } from "@mcpjam/sdk/host-compat";
import type {
  HostComparisonSubject,
  HostConfigDtoWithCatalogFacts,
  HostConfigFieldKind,
} from "@/lib/host-config-field-schema";
import { SupportChip } from "./support-chip";

type Run = NonNullable<HostCompatCatalogHost["modelVisibility"]>[number];
type Part = Extract<HostConfigFieldKind, { kind: "model-visibility" }>["part"];

const CASES = [
  ["A", "Plain conflict"], ["B", "Plain empty content"],
  ["C", "App conflict"], ["D", "App empty content"],
  ["E", "Image"], ["F", "Link"], ["G", "Embedded resource"],
  ["H", "Tool error"], ["I", "Text only"],
] as const;

const EVIDENCE = {
  "captured-input": "Captured model input",
  reply: "Reply evidence only",
  intermediate: "Intermediate evidence only",
};
const META_LABEL = {
  "captured-absence": "Absent in capture",
  "no-echo": "No echo",
  ungraded: "Ungraded",
};

export function visibilityStatus(run: Run, index: number, part: Part) {
  const signal = run.cases[index];
  if (part === "resultMeta") return META_LABEL[run.resultMeta];
  if (part === "content" && (index === 1 || index === 3)) return "Not sent";
  if (part === "structuredContent" && index === 8) return "Not sent";
  if (!signal || signal === "untested") return "Untested";
  if (signal === "ungraded") return "Ungraded";
  if (signal === "truncated") return "Truncated";
  if (signal === "no-echo") return "No echo";
  const missing = run.evidence === "captured-input" ? "Absent in capture" : "No echo";
  const image = signal === "image" || signal === "image-and-structured";
  const structured = signal === "structured" || signal === "both" || signal === "image-and-structured";
  const content = signal === "content" || signal === "both" || image;
  const present = run.evidence === "captured-input" ? "Seen in capture" : "Echoed";
  if (part === "content") return image ? `Image · ${present}` : content ? present : missing;
  if (part === "structuredContent") return structured ? present : missing;
  if (structured && content) return `Both · ${present}`;
  if (structured) return `Structured content · ${present}`;
  if (content) return `Content · ${present}`;
  return missing;
}

function caseReadings(run: Run, part: Part) {
  if (part === "resultMeta") {
    return [[visibilityStatus(run, 0, part), ["Cases A through I"]]] as const;
  }
  const groups = new Map<string, string[]>();
  const indices = part === "emptyField" ? [1, 3, 8] : CASES.map((_, index) => index);
  for (const index of indices) {
    const reading = visibilityStatus(run, index, part);
    const [letter, description] = CASES[index];
    const cases = groups.get(reading) ?? [];
    cases.push(`${letter} ${description}`);
    groups.set(reading, cases);
  }
  return groups;
}

function runsFor(subject: HostComparisonSubject) {
  return (subject.config as HostConfigDtoWithCatalogFacts).modelVisibility ?? [];
}

export function modelVisibilityShareLabel(subject: HostComparisonSubject, part: Part) {
  return runLabel(runsFor(subject), part);
}

function runLabel(runs: Run[], part: Part) {
  return runs.map((run) => {
    const path = run.path === "direct" ? "Direct" : "Code (full value)";
    const evidence = run.evidence === "captured-input" ? "Captured" : EVIDENCE[run.evidence];
    const readings = [...caseReadings(run, part)].map(([reading, cases]) =>
      part === "resultMeta"
        ? reading
        : `${cases.map((name) => name[0]).join("")} ${reading}`,
    );
    return `${path} · ${evidence} · ${readings.join(" / ")}`;
  }).join("\n");
}

export function ModelVisibilityCell({
  subject,
  part,
}: {
  subject: HostComparisonSubject;
  part: Part;
}) {
  return <RunEvidence runs={runsFor(subject)} part={part} />;
}

function RunEvidence({ runs, part }: { runs: Run[]; part: Part }) {
  if (!runs.length) return <SupportChip level="untested" label="Untested" />;
  return (
    <div className="grid gap-3 text-left text-xs">
      {runs.map((run) => (
        <div key={run.path} className="grid gap-1">
          <div className="font-medium">
            {run.path === "direct" ? "Direct call" : "Code mode · full value emitted"}
          </div>
          <a
            href={run.sourceUrl}
            target="_blank"
            rel="noreferrer"
            className="break-words text-muted-foreground underline underline-offset-2 hover:text-foreground"
          >
            {EVIDENCE[run.evidence]} · {run.testedVersion} · <time dateTime={run.testedOn}>{run.testedOn}</time>
          </a>
          <dl className="grid gap-1">
            {[...caseReadings(run, part)].map(([reading, cases]) => (
              <div key={reading}>
                <dt className="inline font-medium">{reading}</dt>
                {" · "}
                <dd className="inline text-muted-foreground">{cases.join(", ")}</dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
    </div>
  );
}

function visibilityGroups(subjects: HostComparisonSubject[], pi?: Run[]) {
  const clients = subjects.map((subject) => ({
    hostId: subject.hostId,
    hostName: subject.hostName,
    runs: runsFor(subject),
  }));
  const tested = clients.filter(({ runs }) => runs.length > 0);
  if (pi?.length) tested.push({ hostId: "pi", hostName: "Pi", runs: pi });
  return { tested, untested: clients.filter(({ runs }) => !runs.length) };
}

export function modelVisibilitySnapshotRows(
  subjects: HostComparisonSubject[],
  part: Part,
  pi?: Run[],
) {
  // The agent caps rows, so keep the evidence cards ahead of untested presets.
  const { tested, untested } = visibilityGroups(subjects, pi);
  return [...tested, ...untested].map(({ hostName, runs }) => ({
    hostName,
    supportLevel: runs.length ? "observed" : "untested",
    supportLabel: runLabel(runs, part) || "Untested",
  }));
}

export function ModelVisibilityResults({
  subjects,
  part,
  pi,
}: {
  subjects: HostComparisonSubject[];
  part: Part;
  pi?: Run[];
}) {
  const { tested, untested } = visibilityGroups(subjects, pi);
  return (
    <section aria-label="Model visibility evidence" className="mt-5 grid gap-3">
      <p className="text-sm text-muted-foreground">
        A missing marker in a model reply is shown as “No echo”. In code mode,
        the script chooses what to emit.
      </p>
      <ul className="grid gap-3 sm:grid-cols-2">
        {tested.map((subject) => (
          <li key={subject.hostId} className="rounded-lg border border-border bg-card p-4 text-card-foreground">
            <h2 className="mb-2 font-semibold">{subject.hostName}</h2>
            <RunEvidence runs={subject.runs} part={part} />
          </li>
        ))}
      </ul>
      {untested.length > 0 && (
        <details className="rounded-lg border border-border px-4 py-3 text-sm">
          <summary className="cursor-pointer font-medium">Untested clients ({untested.length})</summary>
          <ul className="mt-2 grid gap-1 text-muted-foreground sm:grid-cols-2">
            {untested.map((subject) => <li key={subject.hostId}>{subject.hostName}</li>)}
          </ul>
        </details>
      )}
    </section>
  );
}
