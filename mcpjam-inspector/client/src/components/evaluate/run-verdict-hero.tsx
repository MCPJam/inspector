/**
 * Run summary cards report each client/model pairing separately, followed by
 * the run's existing findings and actions.
 */
import { useRunHeaderVerdict } from "./evaluate-run-page";
import { remedyForDiagnostic } from "./stage-remedy";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  CircleAlert,
  CircleCheck,
  Cpu,
  Lightbulb,
  TriangleAlert,
  Wrench,
} from "lucide-react";
import { Skeleton } from "@mcpjam/design-system/skeleton";
import { Badge } from "@mcpjam/design-system/badge";
import { Button } from "@mcpjam/design-system/button";
import { cn } from "@/lib/utils";
import {
  resolveHostLogo,
  resolveHostStyleByName,
  UNKNOWN_HOST_LOGO,
} from "@/lib/host-logo";
import { usePreferencesStoreWithDefaults } from "@/stores/preferences/preferences-provider";
import "./run-verdict-hero.css";

import { formatRunCaseLatencyMs } from "../evals/run-case-groups";
import {
  formatHeroCount,
  type HeroPairingPass,
  type HeroStatDelta,
} from "./run-verdict-hero-deltas";
import type {
  HeroVerdictTone,
  RunVerdictHeroView,
} from "./run-verdict-hero-model";

const VERDICT_TONE_CLASS: Record<HeroVerdictTone, string> = {
  passed: "text-foreground",
  failed: "text-foreground",
  caution: "text-warning",
  neutral: "text-muted-foreground",
};

function StatDelta({ delta }: { delta: HeroStatDelta }) {
  if (delta.direction === "same") return null;
  const Arrow = delta.direction === "up" ? ArrowUp : ArrowDown;
  return (
    <span
      className="inline-flex items-center gap-0.5 text-xs font-medium tabular-nums text-muted-foreground"
      aria-label={`${delta.label.replace(/ pp$/, " percentage points")} vs previous run`}
      data-testid="run-verdict-stat-delta"
    >
      <Arrow className="size-3" aria-hidden />
      {delta.label}
    </span>
  );
}

/** Absent measurements retain their label and a dash. */
function PairingStat({
  label,
  value,
  delta,
}: {
  label: string;
  value: string;
  delta?: HeroStatDelta | null;
}) {
  return (
    <div className="min-w-0" data-testid="run-verdict-pairing-stat">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 flex flex-wrap items-baseline gap-x-1">
        <span
          className="text-base font-semibold tabular-nums"
          aria-label={value === "—" ? label + " not recorded" : undefined}
        >
          {value}
        </span>
        {delta ? <StatDelta delta={delta} /> : null}
      </dd>
    </div>
  );
}

function PairingPassList({
  pairings,
  showDeltas,
}: {
  pairings: HeroPairingPass[];
  showDeltas: boolean;
}) {
  const theme = usePreferencesStoreWithDefaults((state) => state.themeMode);
  return (
    <ul
      className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),1fr))] gap-3"
      data-testid="run-verdict-pairings"
    >
      {pairings.map((pairing) => {
        const host = { name: pairing.client, hostStyle: pairing.hostStyle };
        const hostId =
          pairing.hostStyle ?? resolveHostStyleByName(pairing.client);
        // Web captures use the same artwork as the corresponding hosted client.
        const webStyle =
          hostId === "web-claude"
            ? "claude"
            : hostId === "web-chatgpt"
              ? "chatgpt"
              : null;
        const logo = resolveHostLogo(
          webStyle ? { ...host, hostStyle: webStyle } : host,
          theme,
        );
        const compare = showDeltas && pairing.pending === 0;
        const showPending = !pairing.activity && pairing.pending > 0;
        return (
          <li
            key={pairing.key}
            className="run-pairing min-w-0 overflow-hidden rounded-lg border bg-card text-card-foreground"
            data-host={hostId ?? undefined}
            data-testid="run-verdict-pairing"
          >
            <div className="run-pairing-summary space-y-2 border-b border-border/60 px-4 py-3">
              <div className="flex min-w-0 items-center gap-2">
                <span
                  className="run-pairing-logo grid size-8 shrink-0 place-items-center rounded-md border bg-card"
                  data-light-tile={logo === UNKNOWN_HOST_LOGO ? "" : undefined}
                >
                  <img src={logo} alt="" className="size-5 object-contain" />
                </span>
                <span className="min-w-0">
                  <span className="block break-words text-sm font-semibold">
                    {pairing.client}
                    {pairing.clientVersion ? ` v${pairing.clientVersion}` : ""}
                  </span>
                  <Badge
                    variant="outline"
                    className="mt-0.5 max-w-full bg-card text-card-foreground [&>svg]:shrink-0"
                    title={pairing.model}
                  >
                    <Cpu aria-hidden />
                    <span className="truncate">{pairing.model}</span>
                  </Badge>
                </span>
              </div>

              <span className="sr-only">Pass rate</span>
              <div
                className="flex flex-wrap items-baseline gap-x-2 gap-y-1"
                data-testid="run-verdict-pairing-rate"
              >
                <span className="text-[28px] font-semibold leading-none tabular-nums tracking-tight">
                  {pairing.passRate == null
                    ? "—"
                    : `${Math.round(pairing.passRate)}%`}
                </span>
                {compare && pairing.passRateDelta ? (
                  <StatDelta delta={pairing.passRateDelta} />
                ) : null}
              </div>
              {pairing.passRate != null ? (
                <div
                  aria-hidden
                  className="h-2.5 overflow-hidden rounded-sm bg-[color-mix(in_oklab,var(--card-foreground)_10%,var(--card))]"
                >
                  <div
                    className="run-pairing-pass-fill h-full"
                    style={{ width: pairing.passRate + "%" }}
                  />
                </div>
              ) : null}

              <div className="flex justify-between gap-2 text-xs tabular-nums text-muted-foreground">
                <span>
                  <strong className="font-semibold text-card-foreground">
                    {pairing.passed}
                  </strong>{" "}
                  <span className="lowercase">Passed</span>
                </span>
                <span>
                  <strong className="font-semibold text-card-foreground">
                    {pairing.failed}
                  </strong>{" "}
                  <span className="lowercase">Failed</span>
                </span>
              </div>
              {pairing.activity ? (
                <p className="text-xs font-medium tabular-nums">
                  {pairing.activity}
                </p>
              ) : null}
              {showPending || pairing.cancelled > 0 || pairing.leftRecording > 0 ? (
                <dl className="flex flex-wrap gap-x-4 gap-y-1">
                  {showPending ? (
                    <PairingStat label="Pending" value={String(pairing.pending)} />
                  ) : null}
                  {pairing.cancelled > 0 ? (
                    <PairingStat
                      label="Cancelled"
                      value={String(pairing.cancelled)}
                    />
                  ) : null}
                  {pairing.leftRecording > 0 ? (
                    <PairingStat
                      label="Left the recording"
                      value={String(pairing.leftRecording)}
                    />
                  ) : null}
                </dl>
              ) : null}
            </div>

            <dl className="grid grid-cols-2 gap-x-3 gap-y-2 px-4 py-3 sm:grid-cols-4">
              <PairingStat
                label="P50"
                value={formatRunCaseLatencyMs(pairing.stats.latencyP50Ms)}
                delta={compare ? pairing.statDeltas.latencyP50 : null}
              />
              <PairingStat
                label="P95"
                value={formatRunCaseLatencyMs(pairing.stats.latencyP95Ms)}
                delta={compare ? pairing.statDeltas.latencyP95 : null}
              />
              <PairingStat
                label="Tokens"
                value={pairing.stats.tokens == null ? "—" : formatHeroCount(pairing.stats.tokens)}
              />
              <PairingStat
                label="Calls"
                value={pairing.stats.toolCalls == null ? "—" : formatHeroCount(pairing.stats.toolCalls)}
              />
            </dl>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The hero's own contract-derived explanation.
 *
 * Exported because the run page now hands the findings block into the
 * explanation slot and needs THIS as the fallback: a run with no findings
 * built must still say what broke, in the words prod already ships.
 */
export function HeroExplanation({ view }: { view: RunVerdictHeroView }) {
  const remedy = view.focus ? remedyForDiagnostic(view.focus.diagnostic) : null;
  const hasSentence = view.sentence.text.trim().length > 0;
  const summaryLoading =
    view.pending ||
    (!hasSentence &&
      ["Running", "Pending", "Queued"].includes(view.verdict.word));
  return summaryLoading ? (
    <div
      className="grid divide-y divide-border/40 border-t border-border/60 pt-3 lg:grid-cols-2 lg:divide-x lg:divide-y-0"
      role="status"
      aria-label="Loading run summary"
      data-testid="run-summary-loading"
    >
      {[0, 1].map((column) => (
        <div
          key={column}
          className="min-w-0 space-y-3 py-3 lg:px-4 lg:py-2 lg:first:pl-0"
          aria-hidden="true"
        >
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-4/5" />
        </div>
      ))}
    </div>
  ) : hasSentence ? (
    <div
      className="grid divide-y divide-border/40 border-t border-border/60 pt-3 lg:grid-cols-2 lg:divide-x lg:divide-y-0"
      data-testid="run-verdict-insights"
    >
      <div className="min-w-0 py-3 lg:px-4 lg:py-2 lg:first:pl-0">
        <div className="flex items-baseline justify-between gap-3">
          <h4 className="flex min-w-0 items-center gap-2 text-sm font-semibold">
            {view.sentence.kind === "noFailure" ? (
              <CircleCheck
                className="size-4 text-muted-foreground"
                aria-hidden
              />
            ) : view.sentence.kind === "brokeAt" ? (
              <TriangleAlert
                className="size-4 text-muted-foreground"
                aria-hidden
              />
            ) : (
              <CircleAlert
                className="size-4 text-muted-foreground"
                aria-hidden
              />
            )}
            {view.sentence.kind === "noFailure"
              ? "What passed"
              : view.sentence.kind === "brokeAt"
                ? "What broke"
                : "What happened"}
          </h4>
        </div>
        {hasSentence ? (
          <p
            className="mt-2 max-w-[72ch] text-sm leading-relaxed text-foreground"
            data-testid="run-verdict-sentence"
          >
            {view.sentence.text}
          </p>
        ) : null}
      </div>
      <div className="min-w-0 py-3 lg:px-4 lg:py-2">
        <div className="flex items-baseline justify-between gap-3">
          <h4 className="flex min-w-0 items-center gap-2 text-sm font-semibold">
            {remedy ? (
              <Wrench className="size-4 text-muted-foreground" aria-hidden />
            ) : (
              <Lightbulb className="size-4 text-muted-foreground" aria-hidden />
            )}
            {remedy ? "How to fix" : "Next step"}
          </h4>
        </div>
        <p
          className="mt-2 text-sm leading-relaxed text-foreground"
          data-testid="run-verdict-remedy"
        >
          {remedy?.text ??
            (view.pending
              ? "Results are still arriving. Inspect the live case matrix below as iterations complete."
              : view.sentence.kind === "noFailure"
                ? "Compare with a previous run to check for regressions, or export this report to share the evidence."
                : "Open the case evidence to inspect the recorded result. No specific remediation has been established for this run.")}
        </p>
      </div>
    </div>
  ) : null;
}

export function RunVerdictHero({
  view,
  headerVerdict = view.verdict,
  onOpenFailingTrace,
  actions,
  explanation,
}: {
  view: RunVerdictHeroView;
  headerVerdict?: RunVerdictHeroView["verdict"];
  onOpenFailingTrace?: () => void;
  /** The primary action slot, so the copy-prompt button can land here later. */
  actions?: React.ReactNode;
  /**
   * What sits under the pairing rows.
   *
   * `undefined` keeps the hero's own two columns — the shape prod ships, and
   * what a surface with no findings block still gets. A node REPLACES them, so
   * the run page renders exactly one explanation instead of the hero's and the
   * findings block's side by side. `null` renders neither.
   */
  explanation?: React.ReactNode | null;
}) {
  const inHeader = useRunHeaderVerdict(headerVerdict);
  const showVerdict = !inHeader && view.verdict.word !== "Running";
  const pairings = view.pairings ?? [];
  const hasPairings = pairings.length > 0;
  const canOpenTrace = Boolean(onOpenFailingTrace && view.focus);

  return (
    <section
      className="flex flex-col gap-5 px-5 py-4"
      data-testid="run-verdict-hero"
    >
      <div className="min-w-0 flex-1">
        {showVerdict ? (
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3
              className={cn(
                "text-[30px] font-bold leading-none tracking-tight",
                VERDICT_TONE_CLASS[view.verdict.tone],
              )}
              data-testid="run-verdict-word"
            >
              {view.verdict.word}
            </h3>
            {view.verdict.undecidedLine ? (
              <span className="text-[12.5px] text-muted-foreground">
                {view.verdict.undecidedLine}
              </span>
            ) : null}
          </div>
        ) : null}

        {hasPairings ? (
          <div className={cn(showVerdict && "mt-4")}>
            <PairingPassList
              pairings={pairings}
              showDeltas={
                !view.pending &&
                !["Running", "Pending", "Queued"].includes(headerVerdict.word) &&
                !["Running", "Pending", "Queued"].includes(view.verdict.word)
              }
            />
          </div>
        ) : null}

        {explanation !== undefined ? (
          explanation === null ? null : (
            <div className="border-t border-border/60 pt-3">{explanation}</div>
          )
        ) : (
          <HeroExplanation view={view} />
        )}

        {actions || canOpenTrace ? (
          <div className="mt-4 flex flex-wrap items-center gap-2">
            {actions}
            {canOpenTrace ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8"
                onClick={onOpenFailingTrace}
                data-testid="run-verdict-open-trace"
              >
                Open failing trace
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
