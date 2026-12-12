import type { OAuthConformanceStepResult } from "@mcpjam/sdk";
import {
  CheckRow,
  OAuthStepRow,
  type CheckRowResult,
} from "./ConformanceCheckRows";
import { oauthUnscoredCatalog } from "./conformance-catalogs";

/** A suite's result rows, one per check the run reported. */
export function ShownCheckRows({
  checks,
  runVersion,
  pendingIds,
}: {
  checks: readonly CheckRowResult[];
  /** Part of each row's key, so a new run starts its rows collapsed. */
  runVersion: number;
  /** The checks that ran but are left out of the score. */
  pendingIds?: ReadonlySet<string>;
}) {
  return (
    <>
      {checks.map((check) => (
        <CheckRow
          key={`${runVersion}-${check.id}`}
          check={check}
          pending={pendingIds?.has(check.id) ?? false}
        />
      ))}
    </>
  );
}

/** The OAuth run's steps, one row each. */
export function ShownOAuthStepRows({
  steps,
  runVersion,
  unscored,
}: {
  steps: readonly OAuthConformanceStepResult[];
  runVersion: number;
  /** The steps this server's settings leave out of the score. */
  unscored: readonly string[];
}) {
  return (
    <>
      {steps.map((step) => (
        <OAuthStepRow
          key={`${runVersion}-${step.step}`}
          step={step}
          pending={
            unscored.includes(step.step) ||
            oauthUnscoredCatalog().some(({ id }) => id === step.step)
          }
        />
      ))}
    </>
  );
}
