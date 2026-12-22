import { JsonText } from "@/components/ui/json-editor/json-highlighter";
import { ExpandableJsonBlock } from "@/components/ui/json-editor/json-fullscreen-button";
import { Badge } from "@mcpjam/design-system/badge";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import {
  handOverPrompt,
  handOverRounds,
  roundChanges,
  serverChanges,
} from "@mcpjam/sdk/mocks/definition";
import { CopyFixPromptButton } from "@/components/shared/CopyFixPromptButton";
import type { ClimbDoc, Round } from "./climb-api";
import { plural } from "./climb-format";
import { useMockVersions } from "./use-climb-versions";

/** A value from a definition or the real server's listing: text as it is, anything else as JSON. */
function ValueBlock({ label, value }: { label: string; value: unknown }) {
  const text =
    typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <ExpandableJsonBlock value={value}>
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted px-3 py-2 font-mono text-xs">
          <JsonText text={text} />
        </pre>
      </ExpandableJsonBlock>
    </div>
  );
}

const roundWord = (round: Round) =>
  round.kind === "baseline" ? "the baseline round" : `round ${round.number}`;

/**
 * What the selected round changed on the mock, compared with the round it was
 * measured against, each field with its value before and after. A value the
 * mock did not state is the real server's, from the listing saved with it.
 */
export function RoundChanges({
  round,
  rounds,
}: {
  round: Round;
  rounds: Round[];
}) {
  const against =
    round.kind === "change"
      ? rounds.find((r) => r.runId === round.againstRunId)
      : undefined;
  const versions = useMockVersions(round, against);
  const heading = (
    <h3 className="text-sm font-semibold">What this round changed</h3>
  );

  if (versions.status === "loading") {
    return (
      <section className="flex flex-col gap-2" aria-label="What this round changed">
        {heading}
        <Skeleton className="h-16 w-full" />
      </section>
    );
  }
  if (versions.status !== "ready" || !versions.first) {
    return (
      <section className="flex flex-col gap-2" aria-label="What this round changed">
        {heading}
        <p className="text-sm text-muted-foreground">
          {versions.status === "deleted"
            ? "This climb's mock was deleted, so this round's changes can't be shown."
            : "Couldn't read this round's mock. Reload the page to try again."}
        </p>
      </section>
    );
  }
  const after = versions.first;
  const before = versions.second;
  const changes = roundChanges(before?.definition, after.definition, after.listing);
  const comparedWith =
    round.kind === "baseline"
      ? "The baseline round runs the mock with no changes, so how far its run lands from the real run is the noise."
      : against && before
        ? `Compared with ${roundWord(against)}'s mock: version ${before.version} to ${after.version}.`
        : `Compared with the real server: version ${after.version} of the mock.`;

  return (
    <section className="flex flex-col gap-2" aria-label="What this round changed">
      {heading}
      <p className="text-sm text-muted-foreground">{comparedWith}</p>
      {round.kind === "change" && changes.length === 0 ? (
        <p className="text-sm">
          This round ran the same mock as the round it was compared with, so it tried no change.
        </p>
      ) : null}
      {round.kind === "change" && changes.length > 1 ? (
        <p className="text-sm">
          This round changed {plural(changes.length, "field")}. Its verdict covers them together, so it cannot say which one moved the numbers.
        </p>
      ) : null}
      {after.listingState === "private" ? (
        <p className="text-sm text-muted-foreground">
          The real server&apos;s values are private to the member who saved them, so only the mock&apos;s values show.
        </p>
      ) : null}
      {changes.length > 0 ? (
        <ul className="flex flex-col gap-2" aria-label="Changed fields">
          {changes.map((change) => (
            <li key={change.path} className="flex flex-col gap-2 rounded-md border p-3">
              <span className="text-sm font-medium">{change.summary}</span>
              {change.path.endsWith(".hidden") ? null : (
                <div className="grid gap-2 md:grid-cols-2">
                  {change.before !== undefined ? (
                    <ValueBlock
                      label={change.beforeFrom === "server" ? "Before (real server)" : "Before"}
                      value={change.before}
                    />
                  ) : null}
                  {change.after !== undefined ? (
                    <ValueBlock
                      label={change.afterFrom === "server" ? "After (real server)" : "After"}
                      value={change.after}
                    />
                  ) : null}
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/**
 * The hand-over: what the server's owner changes in its code so the server
 * matches the best round's mock, each change with the real value now and the
 * value to set, and the same list as one prompt for a coding agent. Shown once
 * a change is kept.
 */
export function HandOver({
  climb,
  rounds,
  serverName,
  preview,
}: {
  preview?: boolean;
  climb: ClimbDoc;
  rounds: Round[];
  serverName: string;
}) {
  const picked = handOverRounds(rounds, climb.bestRunId);
  const best = picked.kept.length > 0 ? picked.best : undefined;
  const versions = useMockVersions(best, best ? picked.base : undefined);
  if (!best) return null;
  const title = `Changes to make in ${serverName}`;

  if (versions.status === "loading") {
    return (
      <section className="flex flex-col gap-2" aria-label={title}>
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        <Skeleton className="h-24 w-full" />
      </section>
    );
  }
  if (versions.status !== "ready" || !versions.first) {
    return (
      <section className="flex flex-col gap-2" aria-label={title}>
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        <p className="text-sm text-muted-foreground">
          {versions.status === "deleted"
            ? "This climb's mock was deleted, so the changes to make can't be listed. Each round in the list still says what it tried."
            : `Couldn't read round ${best.number}'s mock. Reload the page to try again.`}
        </p>
      </section>
    );
  }
  const bestVersion = versions.first;
  const baseVersion = versions.second;
  const listing = bestVersion.listing ?? baseVersion?.listing;
  const listingPrivate = [bestVersion, baseVersion].some(
    (v) => v?.listingState === "private",
  );
  const changes = serverChanges(baseVersion?.definition, bestVersion.definition, listing);
  const asPromptRound = (r: Round) => ({
    number: r.number,
    summary: r.summary,
    byMember: r.decidedBy === "member",
  });
  const prompt = handOverPrompt({
    serverName,
    ranWith: climb.runContext,
    keptRounds: picked.kept.map(asPromptRound),
    revertedInside: picked.revertedInside.map(asPromptRound),
    changes,
    suiteId: climb.suiteId,
    bestRunId: best.runId,
    realValuesUnread: listing === undefined,
  });

  return (
    <section className="flex flex-col gap-3" aria-label={title}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
          <p className="max-w-3xl text-sm text-muted-foreground">
            Round {best.number}&apos;s mock did best so far. Make these changes in the server&apos;s code to match it, then rerun the {preview ? "Benchmark" : "suite"} on the built server. A keep on a mock is an improvement only once the built server shows it too.
          </p>
        </div>
        {changes.length > 0 ? (
          <CopyFixPromptButton
            getPrompt={() => prompt}
            title="Copy these changes as one prompt for a coding agent"
          />
        ) : null}
      </div>
      {changes.length === 0 ? (
        <p className="text-sm">
          Round {best.number}&apos;s mock states nothing the real server lacks, so there is nothing to change.
        </p>
      ) : (
        <ol className="flex flex-col gap-2" aria-label="Changes to make">
          {changes.map((change, i) => (
            <li key={`${change.path}:${i}`} className="flex flex-col gap-2 rounded-md border p-3">
              <div className="flex items-start justify-between gap-2">
                <span className="text-sm font-medium">
                  {i + 1}. {change.instruction}
                </span>
                {change.standIn ? (
                  <Badge
                    variant="outline"
                    title="The mock answered here by itself, so no code does this yet."
                  >
                    Stand-in
                  </Badge>
                ) : null}
              </div>
              {change.now !== undefined || change.to !== undefined ? (
                <div className="grid gap-2 md:grid-cols-2">
                  {change.now !== undefined ? <ValueBlock label="Now" value={change.now} /> : null}
                  {change.to !== undefined ? (
                    <ValueBlock
                      label={change.now !== undefined ? "Change to" : "As the mock had it"}
                      value={change.to}
                    />
                  ) : null}
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      )}
      {listing === undefined ? (
        <p className="text-sm text-muted-foreground">
          {listingPrivate
            ? "The real server's values are private to the member who saved them, so each change shows only the new value."
            : "No copy of the real server's values was saved with the mock, so each change shows only the new value."}
        </p>
      ) : null}
      {picked.revertedInside.map((r) => (
        <p key={r._id} className="text-sm">
          Round {r.number} was reverted after later rounds were built on it, so round {best.number}&apos;s mock still carries its change, and this list has it.
        </p>
      ))}
      {picked.keptElsewhere.map((r) => (
        <p key={r._id} className="text-sm">
          Round {r.number} was kept too, but round {best.number}&apos;s mock does not carry its change, so it is not in this list. Try it on top of round {best.number}&apos;s mock in a new round.
        </p>
      ))}
      <p className="text-xs text-muted-foreground">
        Agents read the same list with{" "}
        <code className="font-mono">mcpjam cloud climbs changes --climb {climb._id}</code>
      </p>
    </section>
  );
}
