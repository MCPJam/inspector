import { useLayoutEffect, useMemo, useRef } from "react";
import { HOSTED_MODE } from "@/lib/config";
import {
  getCachedGuestId,
  hasCachedGuestSession,
  subscribeGuestSessionChanges,
} from "@/lib/guest-session";
import { invalidateHostedValidations } from "@/lib/hosted-validation-scope";
import isEqual from "fast-deep-equal";
import { resetTokenCache, setApiContext, type ApiContext } from "@/lib/apis/web/context";
import type {
  McpProtocolVersion,
  XaaEnterprisePolicy,
} from "@mcpjam/sdk/browser";

function watchGuestAccess() {
  // Undefined means no bearer has been issued yet. Null means a session
  // exists without an ID, so its replacement cannot prove continuity.
  let guest = hasCachedGuestSession() ? getCachedGuestId() : undefined;
  return subscribeGuestSessionChanges(() => {
    // Like useActorKey, keep the previous identity through an empty cache
    // while the cookie-backed guest renews its token.
    if (!hasCachedGuestSession()) return;
    const next = getCachedGuestId();
    const changed = guest !== undefined && (!guest || guest !== next);
    guest = next;
    if (changed) {
      resetTokenCache();
      invalidateHostedValidations();
    }
  });
}

interface UseApiContextOptions {
  sessionUserId?: string;
  taskOwnerId?: string | null;
  projectId: string | null;
  serverIdsByName: Record<string, string>;
  clientCapabilities?: Record<string, unknown>;
  clientInfo?: { name?: string; version?: string } & Record<string, unknown>;
  supportedProtocolVersions?: string[];
  mcpProtocolVersionsByServerId?: Record<string, McpProtocolVersion>;
  // SEP-2243 mirroring, resolved from the active host's
  // `mcpProfile.toolParamHeaderMirroring`. Only ever `false`.
  mirrorToolParamHeaders?: boolean;
  // Sibling conformance knobs; only the non-default value is ever set.
  firstPageOnly?: true;
  supportsMrtr?: false;
  suppressListenChannel?: true;
  dropToolListChanged?: true;
  toolCallCancellation?: { legacy?: boolean; modern?: boolean };
  // Active host's enterprise-managed authorization policy (validated `on`
  // value only) — rides ad-hoc chat/eval request bodies.
  xaaPolicy?: XaaEnterprisePolicy;
  clientConfigSyncPending?: boolean;
  getAccessToken: () => Promise<string | undefined | null>;
  // Resolved scenario identity (post-redeem) — drives scenario-aware request
  // shaping inside the API context.
  scenarioId?: string;
  accessVersion?: number;
  isAuthenticated?: boolean;
  hasSession?: boolean;
  enabled?: boolean;
}

export function useApiContext({
  sessionUserId,
  taskOwnerId,
  projectId,
  serverIdsByName,
  clientCapabilities,
  clientInfo,
  supportedProtocolVersions,
  mcpProtocolVersionsByServerId,
  mirrorToolParamHeaders,
  firstPageOnly,
  supportsMrtr,
  suppressListenChannel,
  dropToolListChanged,
  toolCallCancellation,
  xaaPolicy,
  clientConfigSyncPending,
  getAccessToken,
  scenarioId,
  accessVersion,
  isAuthenticated,
  hasSession,
  enabled = true,
}: UseApiContextOptions): void {
  // Callers rebuild some inputs as fresh objects with equal values. Each
  // publish bumps the revision every all-server tools/list fan-out refetches
  // on, so publishing on identity alone loops (PLB-145).
  const publishedRef = useRef<ApiContext | null>(null);
  const validationActor = useMemo(
    () => (sessionUserId ? Symbol() : undefined),
    [sessionUserId]
  );

  const stopGuestWatch = useRef<(() => void) | undefined>(undefined);

  // useLayoutEffect so the global hosted context is set synchronously before
  // any child useEffect hooks fire (e.g. fetchToolsMetadata in useChatSession).
  // With useEffect, React's bottom-up ordering means child passive effects run
  // between this effect's cleanup (which nulls the context) and its setup,
  // causing "Hosted server not found" errors for shared-chat OAuth servers.
  useLayoutEffect(() => {
    if (!enabled) {
      return;
    }

    const next: ApiContext = {
      validationActor,
      taskOwnerId,
      projectId,
      serverIdsByName,
      clientCapabilities,
      clientInfo,
      supportedProtocolVersions,
      mcpProtocolVersionsByServerId,
      mirrorToolParamHeaders,
      firstPageOnly,
      supportsMrtr,
      suppressListenChannel,
      dropToolListChanged,
      toolCallCancellation,
      xaaPolicy,
      clientConfigSyncPending,
      getAccessToken,
      scenarioId,
      accessVersion,
      isAuthenticated,
      hasSession,
    };
    if (publishedRef.current && isEqual(publishedRef.current, next)) {
      return;
    }
    // Keep one subscription for this guest across context refreshes. An
    // unrelated render must not lose the last identity while a token renews.
    if (HOSTED_MODE && !isAuthenticated && !hasSession) {
      stopGuestWatch.current ??= watchGuestAccess();
    } else {
      stopGuestWatch.current?.();
      stopGuestWatch.current = undefined;
    }
    publishedRef.current = next;
    setApiContext(next);
  }, [
    enabled,
    validationActor,
    taskOwnerId,
    projectId,
    serverIdsByName,
    clientCapabilities,
    clientInfo,
    supportedProtocolVersions,
    mcpProtocolVersionsByServerId,
    mirrorToolParamHeaders,
    firstPageOnly,
    supportsMrtr,
    suppressListenChannel,
    dropToolListChanged,
    toolCallCancellation,
    xaaPolicy,
    clientConfigSyncPending,
    getAccessToken,
    scenarioId,
    accessVersion,
    isAuthenticated,
    hasSession,
  ]);

  // Torn down only when disabled or unmounted, not on every input change.
  useLayoutEffect(() => {
    if (!enabled) {
      return;
    }
    return () => {
      stopGuestWatch.current?.();
      stopGuestWatch.current = undefined;
      publishedRef.current = null;
      setApiContext(null);
    };
  }, [enabled]);
}
