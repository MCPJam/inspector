import { useMemo } from "react";
import { useQueries } from "convex/react";
import { ChevronDown } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Collapsible, CollapsibleContent, CollapsibleTrigger,
} from "@mcpjam/design-system/collapsible";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@mcpjam/design-system/table";
import {
  diffRoundSkills, type RoundSkillDifference, type RoundSkillEvidence,
} from "@mcpjam/sdk/mocks/definition";
import { roundSkillEvidence, type Round } from "./climb-api";
import { plural } from "./climb-format";

type Turn = RoundSkillDifference["turns"][number];
type Comparison = RoundSkillDifference["parent"];
const versions = { candidate: "This round", parent: "Parent", original: "Round 0 (baseline)" };
type Version = keyof typeof versions;

function summary(label: string, result: Comparison) {
  if (!result || result.status === "unknown") return `${label} · Unknown. Check whether both runs recorded skills.`;
  if (result.status === "unchanged") return `${label} · No observed changes.`;
  return `${label} · Skills changed in ${plural(result.changedCases.length, "case")}.`;
}

const delivery = { delivered: "Delivered", omitted: "Omitted", filtered: "Excluded" };
const readStatus = { verified: "Verified", changed: "Changed", missing: "Missing", error: "Couldn't read the file. Check the run for details." };

function Observations({ turn, arms }: { turn: Turn; arms: Version[] }) {
  const uris = new Set(arms.flatMap((arm) => turn[arm]?.skills.map((s) => s.uri) ?? []));
  return (
    <div className="flex min-w-0 flex-col gap-2 border-t py-2">
      <p className="break-words">Iteration {turn.iterationNumber} · Turn {turn.turnIndex + 1} · {turn.model.replace(/#([a-f0-9]{8})[a-f0-9]{56}$/i, " · $1")}</p>
      {arms.map((arm) => {
        const row = turn[arm];
        if (!row || row.discovery !== "complete") return (
          <p key={arm} className="text-muted-foreground">
            {versions[arm]} · Unknown. Open the run to check skill discovery.
          </p>
        );
        return !row.skills.length ? <p key={arm}>{versions[arm]} · No skills offered.</p> : null;
      })}
      {Array.from(uris, (uri) => (
        <div className="min-w-0" key={uri}>
          <p className="break-all font-medium">{uri}</p>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Version</TableHead>
                <TableHead>Offered</TableHead>
                <TableHead>Delivery</TableHead>
                <TableHead>Verified reads</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {arms.map((arm) => {
                const row = turn[arm];
                const skill = row?.skills.find((s) => s.uri === uri);
                const unknown = row?.discovery !== "complete";
                const reads = row?.reads.filter((r) => r.skillUri === uri && r.status === "verified").length;
                return (
                  <TableRow key={arm}>
                    <TableCell>{versions[arm]}</TableCell>
                    <TableCell>{skill ? "Yes" : unknown ? "Unknown" : "No"}</TableCell>
                    <TableCell>{skill ? delivery[skill.delivery] : unknown ? "Unknown" : "None"}</TableCell>
                    <TableCell>{unknown && !reads ? "Unknown" : reads}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <Collapsible>
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="sm" className="-ml-2 w-fit text-muted-foreground [&[data-state=open]>svg]:rotate-180">
                Files and reads <ChevronDown aria-hidden />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="space-y-2 break-all text-xs">
              {arms.map((arm) => {
                const row = turn[arm];
                const skill = row?.skills.find((s) => s.uri === uri);
                if (!row || !skill) return null;
                return (
                  <div key={arm} className="space-y-1">
                    <strong>{versions[arm]}</strong>
                    <p>Manifest · {skill.manifestDigest}</p>
                    {skill.files.map((file) => <p key={file.uri}>{file.uri} · {file.digest ?? "Unknown"}</p>)}
                    {row.reads.filter((read) => read.skillUri === uri).map((read, index) => (
                      <p key={index}>{readStatus[read.status]} · {read.uri} {read.digest}</p>
                    ))}
                  </div>
                );
              })}
            </CollapsibleContent>
          </Collapsible>
        </div>
      ))}
    </div>
  );
}

function SkillDetails({ result, round }: { result: RoundSkillDifference; round: Round }) {
  const baseline = round.kind === "baseline";
  const arms: Version[] = baseline ? ["candidate"] : ["candidate", "parent", "original"];
  const cases = new Map<string, Turn[]>();
  for (const turn of result.turns) {
    const group = cases.get(turn.caseKey) ?? [];
    group.push(turn);
    cases.set(turn.caseKey, group);
  }
  const changed = new Set([...(result.parent?.changedCases ?? []), ...(result.original?.changedCases ?? [])]);
  const titles = new Map([...(round.cases ?? []), ...(round.originalCases ?? [])].map((c) => [c.caseKey, c.title]));
  return (
    <>
      {baseline ? (
        <p>{result.complete ? "Skills in round 0" : "Skill delivery is unknown. Open round 0 to check which skills the server listed."}</p>
      ) : (
        <div>
          <p>{summary("Parent", result.parent)}</p>
          <p>{summary(versions.original, result.original)}</p>
        </div>
      )}
      <p className="text-muted-foreground">A file read alone cannot show whether a skill helped.</p>
      {[...cases].sort(([a], [b]) => Number(changed.has(b)) - Number(changed.has(a))).map(([key, turns]) => (
        <Collapsible key={key}>
          <CollapsibleTrigger asChild>
            <Button variant="ghost" size="sm" className="-ml-2 h-auto max-w-full whitespace-normal break-all text-left [&[data-state=open]>svg]:rotate-180">
              {titles.get(key) || key}{changed.has(key) ? " · Changed" : ""} <ChevronDown aria-hidden />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            {turns.map((turn, index) => <Observations key={index} turn={turn} arms={arms} />)}
          </CollapsibleContent>
        </Collapsible>
      ))}
    </>
  );
}

export function RoundSkills({ climbId, round }: { climbId: string; round: Round }) {
  const number = round.number;
  const queries = useMemo(() => ({
    evidence: { query: roundSkillEvidence, args: { climbId, number } },
  }), [climbId, number]);
  // A deleted run or lost access must not replace the rest of the round with an error.
  const data: RoundSkillEvidence | Error | null | undefined = useQueries(queries).evidence;
  const result = useMemo(() => data && !(data instanceof Error) ? diffRoundSkills(data) : null, [data]);
  return (
    <section className="flex min-w-0 flex-col gap-2 text-sm" aria-label="Server skills">
      <h3 className="font-semibold">Server skills</h3>
      {data === undefined && <p>Loading skills…</p>}
      {result && <SkillDetails result={result} round={round} />}
      {data !== undefined && !result && (
        <p>Skill delivery is unknown. Open the run to check its recorded skills.</p>
      )}
    </section>
  );
}
