import { ChevronDown } from "lucide-react";
import { Button } from "@mcpjam/design-system/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@mcpjam/design-system/collapsible";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@mcpjam/design-system/table";
import type { PlatformClimbComparison as Comparison, PlatformClimbRoundMeasurement } from "@mcpjam/sdk/platform";
import type { CaseMove } from "./climb-api";
import { plural } from "./climb-format";

const next: Record<Comparison["next"], string> = {
  rerun_both: "Run both versions again with the same cases and settings.",
  repair_evidence: "Check both runs for incomplete results.",
  add_matched_cases: "Add cases for the missing goals or personas and run both versions.",
  verify_coverage_and_families: "Check which goals the cases cover and which cases share a starting point.",
  repeat_unstable: "Repeat the cases with mixed results on both versions.",
  review_changes: "Review which cases improved or regressed before deciding.",
};

const unverified = new Map([
  ["missing_context", "run settings"],
  ["missing_inventory", "the tools and skills available in each run"],
  ["unknown_independence", "which cases share a starting point"],
  ["unknown_coverage", "which goals the cases cover"],
]);

const reasons: Record<string, string> = {
  missing_run: "Check the climb history for the missing run.",
  run_incomplete: "Open both runs to see which one stopped early.",
  wrong_run: "Check which result came from a different run.",
  context_changed: "Compare the settings that changed between runs.",
  inventory_changed: "Review the tools and skills that changed outside the plan.",
  dataset_changed: "Check which cases changed between runs.",
  missing_tokens: "Check the run details for missing token counts.",
  missing_coverage: "Look for goals or personas with no cases.",
  missing_case: "Find the case with no results in the run details.",
  iteration_mismatch: "Compare the recorded iterations with the planned set.",
  missing_snapshot: "Check which iteration lacks a saved case.",
  model_changed: "Compare the models used in both runs.",
  lost: "Check the run for an interrupted iteration.",
  ungraded: "Check which iteration has no grade.",
};

const number = (n: number | null) =>
  n === null ? "Unavailable" : n.toLocaleString(undefined, { maximumFractionDigits: 2 });

export function RoundMeasurement({
  measurement, parent, moves,
}: {
  measurement: PlatformClimbRoundMeasurement;
  parent?: number;
  moves: CaseMove[];
}) {
  const titles = new Map(moves.map((move) => [move.caseKey, move.title]));
  const title = (key: string) => titles.get(key) || key;
  return (
    <section className="flex min-w-0 flex-col gap-3 text-sm" aria-label="Round measurements">
      <h3 className="font-semibold">
        Target · {measurement.target === "tokens" ? "Tokens per task" : "Pass rate"}
      </h3>
      <p className="text-muted-foreground">These results cover the tested cases only.</p>
      <ComparisonView label={parent === undefined ? "Parent" : `Parent (round ${parent})`} data={measurement.parent} title={title} />
      <ComparisonView label="Round 0 (baseline)" data={measurement.original} title={title} />
    </section>
  );
}

function ComparisonView({ label, data, title }: {
  label: string;
  data: Comparison;
  title: (key: string) => string;
}) {
  const { before, after, independentFamilies, cases, missingCases, repeat } = data;
  const mixed = new Set(repeat);
  const unknown = data.reasons.flatMap((code) => unverified.get(code) ?? []);
  const checks = data.reasons.filter((code) => !unverified.has(code));
  const uncertain = data.status === "insufficient_evidence";
  // Repeating cases cannot supply historical settings that the host never recorded.
  const guidance = unknown.length && data.next !== "add_matched_cases"
    ? "Open the details to see what MCPJam couldn't verify."
    : next[data.next];
  const ordered = [...cases].sort((a, b) => a.quality - b.quality || (a.saving ?? 0) - (b.saving ?? 0));
  return (
    <section className="flex min-w-0 flex-col gap-2" aria-label={label}>
      <h4 className="font-medium">{label}</h4>
      {before && after ? (
        <Table className="tabular-nums">
          <TableHeader>
            <TableRow>
              <TableHead>Version</TableHead>
              <TableHead>Passed</TableHead>
              <TableHead>Tokens per task</TableHead>
              <TableHead>Tokens per passed iteration</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {[before, after].map((row, index) => (
              <TableRow key={index}>
                <TableCell>{index === 0 ? label : "This round"}</TableCell>
                <TableCell>{row.passed} of {row.total}</TableCell>
                <TableCell>{number(row.tokensPerTask)}</TableCell>
                <TableCell>{number(row.tokensPerPass)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : <p>Overall results unavailable. Open the run to see which cases finished.</p>}
      <p className="text-muted-foreground">
        {uncertain ? <span className="font-medium text-foreground">Review before deciding. </span> : null}
        {guidance}
      </p>
      <Collapsible>
        <CollapsibleTrigger asChild>
          <Button variant="ghost" size="sm" className="-ml-2 w-fit text-muted-foreground [&[data-state=open]>svg]:rotate-180">
            Details · {plural(cases.length, "matched case")}
            <ChevronDown aria-hidden />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-2 pt-1">
          {unknown.length ? (
            <p>MCPJam couldn’t verify {new Intl.ListFormat("en").format(unknown)}. Check the run details before comparing.</p>
          ) : null}
          {checks.map((code) => (
            <p key={code}>{reasons[code] ?? "Couldn't compare the runs. Check the settings for both versions."}</p>
          ))}
          {independentFamilies !== null ? <p>Independent case groups · {number(independentFamilies)}</p> : null}
          {missingCases.length ? <p className="break-words">Missing results · {missingCases.map(title).join(", ")}</p> : null}
          {cases.length ? (
            <Table className="tabular-nums">
              <TableHeader>
                <TableRow>
                  <TableHead>Case</TableHead>
                  <TableHead>Passed before</TableHead>
                  <TableHead>Passed now</TableHead>
                  <TableHead>Pass rate change</TableHead>
                  <TableHead>Tokens saved per task</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ordered.map((row) => (
                  <TableRow key={row.key}>
                    <TableCell className="whitespace-normal break-words">
                      {title(row.key)}
                      {mixed.has(row.key) ? <span className="block text-xs text-muted-foreground">Mixed results</span> : null}
                    </TableCell>
                    <TableCell>{row.before.passed} of {row.before.total}</TableCell>
                    <TableCell>{row.after.passed} of {row.after.total}</TableCell>
                    <TableCell>{number(100 * row.quality)} points</TableCell>
                    <TableCell>{number(row.saving)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : null}
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}
