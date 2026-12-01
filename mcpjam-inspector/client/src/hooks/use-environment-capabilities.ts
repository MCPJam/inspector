import { useEffect, useRef, useState } from "react";
import * as ConvexReact from "convex/react";
import { shouldQueryProjectId } from "@/hooks/useProjects";

/** What `projectEnvironments:getCapabilities` advertises (fields read here). */
export type EnvironmentCapabilities = {
  boundedEvalRuleAuthoring?: boolean;
  /** `deriveEnvironments` / `testSuites:deriveSuiteEnvironments`. */
  environmentDerivation?: boolean;
  environmentQuickRuns?: boolean;
  ephemeralEnvironmentLaunch?: boolean;
  modelMatrix?: boolean;
  /** Settings writes accept `environmentSettings` for environment suites. */
  environmentSuiteSettings?: boolean;
  /** `createTestSuite` takes `environmentIds` / `environmentTargets`. */
  createSuiteWithEnvironments?: boolean;
  /** Environment writes accept `skillScope: 'all-shared-library'`. */
  allSharedLibrarySkillScope?: boolean;
};

/**
 * One-shot probe of `projectEnvironments:getCapabilities`, the same way
 * `useModelMatrixCapability` probes it: through `useConvex().query` in an
 * effect, because `useQuery` throws during render on a function an older
 * backend does not have.
 *
 * Returns `undefined` while probing, the capabilities on success, and `null`
 * on skew or any other failure (a caller then keeps its conservative path).
 */
export function useEnvironmentCapabilities(
  projectId: string | null | undefined,
): EnvironmentCapabilities | null | undefined {
  // A test mock may omit `useConvex`; treat that as "no capabilities".
  let convex:
    { query: (name: never, args: never) => Promise<unknown> } | undefined;
  try {
    const useConvex = (ConvexReact as { useConvex?: () => typeof convex })
      .useConvex;
    if (typeof useConvex === "function") convex = useConvex();
  } catch {
    convex = undefined;
  }
  const [state, setState] = useState<
    EnvironmentCapabilities | null | undefined
  >(undefined);
  // Probed once per project: the client is read through a ref so a caller
  // (or a test double) whose `useConvex()` is not referentially stable does
  // not re-probe, and re-render, on every render.
  const convexRef = useRef(convex);
  convexRef.current = convex;
  const hasConvex = Boolean(convex);

  useEffect(() => {
    const convex = convexRef.current;
    const normalized = projectId?.trim() || null;
    if (!normalized || !shouldQueryProjectId(normalized) || !convex) {
      // Nothing to probe: callers take their conservative path rather than
      // wait on an answer that never comes.
      setState(null);
      return;
    }
    let cancelled = false;
    setState(undefined);
    void convex
      .query(
        "projectEnvironments:getCapabilities" as never,
        {
          projectId: normalized,
        } as never,
      )
      .then((caps: unknown) => {
        if (cancelled) return;
        setState(
          caps !== null && typeof caps === "object"
            ? (caps as EnvironmentCapabilities)
            : null,
        );
      })
      .catch(() => {
        if (!cancelled) setState(null);
      });
    return () => {
      cancelled = true;
    };
  }, [hasConvex, projectId]);

  return state;
}
