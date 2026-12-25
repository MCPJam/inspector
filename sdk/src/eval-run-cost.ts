/**
 * Shared cost-line rollup and formatter for every developer-facing eval surface
 * (hosted CLI, local `mcpjam test`, SDK `run()`, and GitHub Action reports).
 *
 * Never renders `$0.00` — an unpriced or zero-cost observation is reported as
 * unpriced/unavailable rather than a dollar zero.
 */

const SMALLEST_SHOWN_COST_USD = 0.0001;

export interface EvalRunCostBasisInput {
  status?: string;
  source?: string;
  reason?: string;
}

export interface EvalRunCostIterationInput {
  usage?: {
    estimatedCostUsd?: number | null;
    costBasis?: EvalRunCostBasisInput | null;
  } | null;
  /**
   * Locally confirmed billing rail when the caller knows it directly:
   * - `"byok"`: confirmed developer's own model key (local `rail: "byok"`, SDK `provider !== "mcpjam"`).
   * - `"mcpjam"`: MCPJam-billed model whose price is not available locally.
   */
  billingRail?: "byok" | "mcpjam";
}

export interface EvalRunCostSummary {
  totalUsd: number | null;
  totalIterations: number;
  pricedIterations: number;
  ownKeyIterations: number;
  unavailableMcpjamIterations: number;
  includesRunnerReported: boolean;
  complete: boolean;
}

export interface SummarizeEvalRunCostOptions {
  complete?: boolean;
}

/**
 * Format a strictly positive USD amount matching the app's precision rules.
 * Returns `undefined` for zero, negative, or non-finite values so callers
 * never render `$0.00`.
 */
export function formatEvalCostUsd(value: number): string | undefined {
  if (!Number.isFinite(value) || value <= 0) {
    return undefined;
  }
  if (value < SMALLEST_SHOWN_COST_USD) {
    return `<$${SMALLEST_SHOWN_COST_USD.toFixed(4)}`;
  }
  if (value < 0.01) {
    return `$${value.toFixed(4)}`;
  }
  return `$${value.toFixed(2)}`;
}

export function summarizeEvalRunCost(
  iterations: readonly EvalRunCostIterationInput[],
  options: SummarizeEvalRunCostOptions = {}
): EvalRunCostSummary {
  let totalUsd = 0;
  let pricedIterations = 0;
  let ownKeyIterations = 0;
  let unavailableMcpjamIterations = 0;
  let includesRunnerReported = false;

  for (const iteration of iterations) {
    const cost = iteration.usage?.estimatedCostUsd;
    if (typeof cost === "number" && Number.isFinite(cost) && cost > 0) {
      totalUsd += cost;
      pricedIterations += 1;
      if (iteration.usage?.costBasis?.source === "sdk_runner") {
        includesRunnerReported = true;
      }
      continue;
    }

    if (
      iteration.billingRail === "byok" ||
      iteration.usage?.costBasis?.reason === "byok"
    ) {
      ownKeyIterations += 1;
    } else if (iteration.billingRail === "mcpjam") {
      unavailableMcpjamIterations += 1;
    }
  }

  return {
    totalUsd: pricedIterations > 0 && totalUsd > 0 ? totalUsd : null,
    totalIterations: iterations.length,
    pricedIterations,
    ownKeyIterations,
    unavailableMcpjamIterations,
    includesRunnerReported,
    complete: options.complete ?? true,
  };
}

export function formatEvalRunCostLine(
  input: EvalRunCostSummary | readonly EvalRunCostIterationInput[],
  options?: SummarizeEvalRunCostOptions
): string {
  const summary = Array.isArray(input)
    ? summarizeEvalRunCost(input, options)
    : (input as EvalRunCostSummary);

  const amount =
    summary.totalUsd !== null ? formatEvalCostUsd(summary.totalUsd) : undefined;

  if (amount !== undefined && summary.pricedIterations > 0) {
    const qualifiers: string[] = [];
    const partial =
      !summary.complete || summary.pricedIterations < summary.totalIterations;
    if (partial) {
      const totalLabel = summary.complete
        ? `${summary.totalIterations}`
        : `${summary.totalIterations}+`;
      if (summary.ownKeyIterations > 0) {
        qualifiers.push(`${summary.pricedIterations} of ${totalLabel} priced`);
        qualifiers.push(
          `${summary.ownKeyIterations} used your own model key`
        );
      } else {
        qualifiers.push(
          `${summary.pricedIterations} of ${totalLabel} iterations priced`
        );
      }
    }
    if (summary.includesRunnerReported) {
      qualifiers.push("includes runner-reported");
    }
    return qualifiers.length > 0
      ? `Estimated cost: ${amount} (${qualifiers.join("; ")})`
      : `Estimated cost: ${amount}`;
  }

  if (summary.unavailableMcpjamIterations > 0) {
    return "Cost: unavailable";
  }

  if (
    summary.ownKeyIterations > 0 &&
    summary.ownKeyIterations === summary.totalIterations
  ) {
    return "Cost: not priced (you used your own model key)";
  }

  return "Cost: not priced";
}
