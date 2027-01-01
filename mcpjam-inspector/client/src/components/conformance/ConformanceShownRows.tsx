import type { OAuthConformanceStepResult } from "@mcpjam/sdk";
import {
  isHiddenCheckId,
  withoutHiddenChecks,
} from "@/shared/conformance-new-checks";
import {
  CheckRow,
  OAuthStepRow,
  type CheckRowResult,
} from "./ConformanceCheckRows";
import {
  oauthUnscoredCatalog,
  useNewChecksEnabled,
} from "./conformance-catalogs";

/** A suite's result rows, without the checks `conformance-new-checks` hides. */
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
  const newChecks = useNewChecksEnabled();
  return (
    <>
      {withoutHiddenChecks(checks, newChecks).map((check) => (
        <CheckRow
          key={`${runVersion}-${check.id}`}
          check={check}
          pending={pendingIds?.has(check.id) ?? false}
        />
      ))}
    </>
  );
}

/** The OAuth run's steps, without the ones `conformance-new-checks` hides. */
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
  const newChecks = useNewChecksEnabled();
  return (
    <>
      {steps
        .filter((step) => !isHiddenCheckId(step.step, newChecks))
        .map((step) => (
          <OAuthStepRow
            key={`${runVersion}-${step.step}`}
            step={step}
            pending={
              unscored.includes(step.step) ||
              oauthUnscoredCatalog(true).some(({ id }) => id === step.step)
            }
          />
        ))}
    </>
  );
}
