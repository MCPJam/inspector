/**
 * The harness each host runs, for the model pickers that must disable the
 * models a harness cannot run (`lib/harness-model-locks.ts`).
 *
 * Reads each host's detail (its `runtime`) — one subscription per host, over
 * the handful of hosts a picker shows, for callers that hold only ids.
 * An unanswered or failed read (including an id that is not a real host, such
 * as a catalog slug) is `undefined` ("not known yet"), which the lock
 * helpers treat like an emulated host: nothing is disabled on a guess, and the
 * server's admission still refuses what the picker could not see.
 */
import { useCallback, useMemo } from "react";
import { useConvex, useQueries } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { useDbUserReady } from "@/contexts/db-user-ready-context";
import type { HostDetail } from "@/hooks/useClients";
import {
  harnessTargetOfHost,
  type HarnessModelTarget,
} from "@/lib/harness-model-locks";

const getHostQuery = makeFunctionReference<
  "query",
  { hostId: string },
  HostDetail | null
>("hosts:getHost");

/** `hostId` → the host's harness target, `null` for an emulated host, or
 *  absent while unknown. */
export function useHostHarnessTargets(
  hostIds: readonly string[],
): Record<string, HarnessModelTarget | null> {
  const hosts = useHostDetails(hostIds);
  return useMemo(
    () => Object.fromEntries(
      Object.entries(hosts).flatMap(([id, host]) =>
        host && !(host instanceof Error) ? [[id, harnessTargetOfHost(host)]] : [],
      ),
    ),
    [hosts],
  );
}

/** Absent while loading, null for a missing host, and Error for a failed read. */
export function useHostDetails(
  hostIds: readonly string[],
): Record<string, HostDetail | null | Error> {
  const isUserReady = useDbUserReady();
  const key = isUserReady
    ? [...new Set(hostIds.map((id) => id.trim()).filter(Boolean))]
        .sort()
        .join(",")
    : "";
  const queries = useMemo<Parameters<typeof useQueries>[0]>(() => {
    const request: Parameters<typeof useQueries>[0] = {};
    for (const hostId of key ? key.split(",") : []) {
      request[hostId] = { query: getHostQuery, args: { hostId } };
    }
    return request;
  }, [key]);
  const results = useQueries(queries);

  return useMemo(() => {
    const byHost: Record<string, HostDetail | null | Error> = {};
    for (const hostId of key ? key.split(",") : []) {
      const result = results[hostId] as HostDetail | null | Error | undefined;
      if (result === undefined) continue;
      byHost[hostId] = result;
    }
    return byHost;
  }, [key, results]);
}

/**
 * An imperative read of one host's harness, for code that learns which hosts
 * matter only at call time (the composer resolver). A failed read degrades to
 * `null` (emulated): nothing is skipped on a guess, and the run admission
 * still refuses an incompatible pair.
 */
export function useHostHarnessLoader(): (
  hostId: string,
) => Promise<HarnessModelTarget | null> {
  const convex = useConvex();
  return useCallback(
    async (hostId: string) => {
      try {
        const host = await convex.query(getHostQuery, { hostId });
        return host ? harnessTargetOfHost(host) : null;
      } catch {
        return null;
      }
    },
    [convex],
  );
}
