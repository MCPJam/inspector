import { useSyncExternalStore } from "react";
import {
  getApiContextRevision,
  localServerNameForId,
  subscribeApiContext,
} from "@/lib/apis/web/context";

type ServerNameForId = (serverId: string) => string | undefined;

/** One lookup per API context revision, so its identity changes when the names can. */
let snapshot: { revision: number; nameFor: ServerNameForId } | undefined;

function readNameForId(): ServerNameForId {
  const revision = getApiContextRevision();
  if (snapshot?.revision !== revision) {
    snapshot = { revision, nameFor: (serverId) => localServerNameForId(serverId) };
  }
  return snapshot.nameFor;
}

/**
 * `localServerNameForId`, re-read whenever the API context changes. The
 * project's server names can load after the first rows that need them, so a
 * memo that labels rows with it lists it as a dependency and re-runs then.
 */
export function useLocalServerNameForId(): ServerNameForId {
  return useSyncExternalStore(subscribeApiContext, readNameForId, readNameForId);
}
