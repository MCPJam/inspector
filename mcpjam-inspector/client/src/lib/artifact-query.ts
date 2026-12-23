import { useQuery } from "convex/react";
import type { Value } from "convex/values";
import { useEffect, useRef } from "react";
import { useSoftQuery, type SoftQueryResult } from "@/hooks/use-soft-query";
import { registerArtifactUrls, useArtifactUrlEpoch } from "./artifact-urls";

/**
 * `useQuery` for queries whose results carry artifact links. Identical until
 * a link expires somewhere on the page; from then on the arguments carry
 * `urlEpoch`, which re-runs the query on the server. While that re-run is in
 * flight the previous result for the SAME arguments stays on screen, so a
 * refresh never blanks a view. Every result's links are registered.
 *
 * The backend accepts `urlEpoch` on every query it applies to. It is only
 * ever sent after the backend has served an artifact link, i.e. after the
 * backend that understands it is deployed.
 */
export function useArtifactQuery<T>(
  name: string,
  args: Record<string, unknown> | "skip",
): T | undefined {
  const queryArgs = useArtifactQueryArgs(args);
  const result = useQuery(name as never, queryArgs as never) as T | undefined;
  return useRetainedArtifactResult(args, result);
}

/**
 * `useArtifactQuery` for a caller that renders some refusals itself: the error
 * is returned instead of thrown during render. The caller must rethrow the
 * errors it does not handle.
 */
export function useArtifactQueryResult<T>(
  name: string,
  args: Record<string, Value> | "skip",
): SoftQueryResult<T> {
  const queryArgs = useArtifactQueryArgs(args);
  const { data, error } = useSoftQuery<T>(name, queryArgs);
  const retained = useRetainedArtifactResult(args, data);
  return { data: error ? undefined : retained, error };
}

function useArtifactQueryArgs<A extends Record<string, unknown>>(
  args: A | "skip",
): (A & { urlEpoch?: number }) | "skip" {
  const epoch = useArtifactUrlEpoch();
  return args === "skip" || epoch === undefined
    ? args
    : { ...args, urlEpoch: epoch };
}

function useRetainedArtifactResult<T>(
  args: Record<string, unknown> | "skip",
  result: T | undefined,
): T | undefined {
  useEffect(() => {
    if (result !== undefined) registerArtifactUrls(result);
  }, [result]);
  const argsKey = args === "skip" ? null : JSON.stringify(args);
  const previous = useRef<{ argsKey: string; value: T } | null>(null);
  if (argsKey === null) return undefined;
  if (result !== undefined) {
    previous.current = { argsKey, value: result };
    return result;
  }
  return previous.current?.argsKey === argsKey
    ? previous.current.value
    : undefined;
}
