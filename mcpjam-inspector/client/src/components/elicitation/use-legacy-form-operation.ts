import { useEffect, useRef, useState } from "react";
import type { LegacyFormTarget } from "@/lib/legacy-form-answers";
import type { HostedElicitationRequestEvent } from "@/shared/hosted-elicitation";
import type { PluginFormOperation } from "@/shared/plugin-form-services";
import { checkPluginFormDestination } from "./form-files";

type Found = { target: LegacyFormTarget } | { error: unknown };
type Lookup = {
  key: string;
  settle: (found: Found) => void;
  found: Promise<Found>;
};

type Identity = Pick<
  HostedElicitationRequestEvent,
  "rendezvousId" | "serverId" | "expiresAt"
> & { projectId: string; workspaceId: string; sourceToken: string };

async function lookTarget(
  identity: Identity,
  signal: AbortSignal,
): Promise<{ operation?: PluginFormOperation; toolCallId?: string }> {
  const { projectId, workspaceId, serverId, expiresAt } = identity;
  const { operation, toolCallId } = await checkPluginFormDestination({
    scope: { projectId, workspaceId },
    sourceToken: identity.sourceToken,
    parent: { kind: "legacy", id: identity.rendezvousId, round: 0 },
    expiresAt,
    signal,
    includeOperation: true,
  });
  if (signal.aborted) return {};
  if (
    operation?.projectId === projectId &&
    operation.workspaceId === workspaceId &&
    operation.serverId === serverId &&
    operation.expiresAt <= expiresAt &&
    operation.expiresAt > Date.now()
  )
    return { operation };
  return toolCallId ? { toolCallId } : {};
}

function lookupFor(lookup: { current: Lookup | undefined }, key: string) {
  if (lookup.current?.key !== key) {
    let settle!: (found: Found) => void;
    const found = new Promise<Found>((resolve) => (settle = resolve));
    lookup.current = { key, settle, found };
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
    if (!pluginFormSourceToken || expiresAt <= Date.now())
      return settle({ target: {} });
    const controller = new AbortController();
    const expiry = setTimeout(() => {
      controller.abort();
      setResolved(undefined);
    }, expiresAt - Date.now());
    const identity = {
      projectId,
      workspaceId,
      rendezvousId,
      serverId,
      expiresAt,
      sourceToken: pluginFormSourceToken,
    };
    // The shared service reader reports failures; an Accept looks again.
    void lookTarget(identity, controller.signal).then(
      (target) => {
        if (target.operation)
          setResolved({ key, operation: target.operation });
        settle({ target });
      },
      (error: unknown) => settle({ error }),
    );
    return () => {
      controller.abort();
      clearTimeout(expiry);
      settle({ target: {} });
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
    /**
     * What the answer applies to once its lookup ends; empty when nothing
     * runs it. A failed lookup is retried once, and rejects if it fails again.
     */
    resolveTarget: async (): Promise<LegacyFormTarget> => {
      if (operation) return { operation };
      const found = await lookupFor(lookup, key).found;
      if (!("error" in found)) return found.target;
      if (!pluginFormSourceToken) return {};
      return lookTarget(
        {
          projectId,
          workspaceId,
          rendezvousId,
          serverId,
          expiresAt,
          sourceToken: pluginFormSourceToken,
        },
        new AbortController().signal,
      );
    },
  };
}
