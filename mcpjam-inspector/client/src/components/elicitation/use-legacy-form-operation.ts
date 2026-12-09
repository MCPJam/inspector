import { useEffect, useRef, useState } from "react";
import type { HostedElicitationRequestEvent } from "@/shared/hosted-elicitation";
import type { PluginFormOperation } from "@/shared/plugin-form-services";
import { checkPluginFormDestination } from "./form-files";

type Lookup = {
  key: string;
  settle: (operation?: PluginFormOperation) => void;
  operation: Promise<PluginFormOperation | undefined>;
};

function lookupFor(lookup: { current: Lookup | undefined }, key: string) {
  if (lookup.current?.key !== key) {
    let settle!: (operation?: PluginFormOperation) => void;
    const operation = new Promise<PluginFormOperation | undefined>(
      (resolve) => (settle = resolve),
    );
    lookup.current = { key, settle, operation };
  }
  return lookup.current;
}

/** Resolve only the authenticated source's identity; never derive it from form fields. */
export function useLegacyFormOperation(
  projectId: string,
  workspaceId: string,
  request: HostedElicitationRequestEvent,
) {
  const { rendezvousId, pluginFormSourceToken, serverId, expiresAt } = request;
  const key = JSON.stringify([
    projectId,
    workspaceId,
    rendezvousId,
    pluginFormSourceToken,
    serverId,
    expiresAt,
  ]);
  const [resolved, setResolved] = useState<{
    key: string;
    operation: PluginFormOperation;
  }>();
  const lookup = useRef<Lookup>(undefined);
  useEffect(() => {
    const pending = lookupFor(lookup, key);
    const { settle } = pending;
    if (!pluginFormSourceToken || expiresAt <= Date.now()) return settle();
    const controller = new AbortController();
    const expiry = setTimeout(() => {
      controller.abort();
      setResolved(undefined);
    }, expiresAt - Date.now());
    void checkPluginFormDestination({
      scope: { projectId, workspaceId },
      sourceToken: pluginFormSourceToken,
      parent: { kind: "legacy", id: rendezvousId, round: 0 },
      expiresAt,
      signal: controller.signal,
      includeOperation: true,
    })
      .then(({ operation }) => {
        if (
          !controller.signal.aborted &&
          operation?.projectId === projectId &&
          operation.workspaceId === workspaceId &&
          operation.serverId === serverId &&
          operation.expiresAt <= expiresAt &&
          operation.expiresAt > Date.now()
        ) {
          setResolved({ key, operation });
          settle(operation);
        } else settle();
      })
      .catch(() => {
        // The shared service reader reports failures; a missing identity cannot extend a call.
        settle();
      });
    return () => {
      controller.abort();
      clearTimeout(expiry);
      settle();
      if (lookup.current === pending) lookup.current = undefined;
    };
  }, [
    key,
    projectId,
    workspaceId,
    rendezvousId,
    pluginFormSourceToken,
    serverId,
    expiresAt,
  ]);
  const operation = resolved?.key === key ? resolved.operation : undefined;
  return {
    operation,
    /** The operation once its lookup ends; undefined when it has none. */
    resolveOperation: () =>
      operation ? Promise.resolve(operation) : lookupFor(lookup, key).operation,
  };
}
