import type { ConformanceAutofillPreview } from "@/shared/conformance-autofill-preview";
import type {
  ConformanceProbes,
  ConformanceSelection,
  ProtocolVersionPin,
} from "@/shared/conformance-settings";
import { localPost } from "./local-post";
import { isHostedMode } from "./mode-client";
import { getApiAuthorizationHeader } from "./web/api-authorization";
import { webPost } from "./web/base";

export interface AutofillRequest {
  projectId: string;
  serverId?: string;
  serverName: string;
  connectionId?: string;
  version: ProtocolVersionPin;
  probes: ConformanceProbes;
  selection: ConformanceSelection;
  suites?: string[];
  eventCheckIds?: string[];
  previousPlanId?: string;
}

async function post<T>(
  action: "" | "/review" | "/decide" | "/correct",
  body: object,
  signal?: AbortSignal,
): Promise<T> {
  const path = `/conformance/autofill${action}`;
  if (isHostedMode()) return webPost(`/api/web${path}`, body, { signal });
  const convexAuthToken = (await getApiAuthorizationHeader())?.replace(
    /^Bearer /i,
    "",
  );
  if (!convexAuthToken) throw new Error("Sign in to use Autofill.");
  return localPost(`/api/mcp${path}`, { ...body, convexAuthToken }, { signal });
}

export const autofillConformance = (
  request: AutofillRequest,
  signal: AbortSignal,
) => post<ConformanceAutofillPreview>("", request, signal);

export const reviewConformanceAutofill = (
  planId: string,
  signal: AbortSignal,
) => post<ConformanceAutofillPreview>("/review", { planId }, signal);

export const decideConformanceAutofill = (
  { planId, serverName }: ConformanceAutofillPreview,
  approve: boolean,
  signal?: AbortSignal,
) =>
  post<{ ok: true }>(
    "/decide",
    {
      planId,
      approve,
      ...(!isHostedMode() ? { serverName } : {}),
    },
    signal,
  );

export const saveConformanceCorrections = (
  { planId, serverName }: ConformanceAutofillPreview,
  probes: ConformanceProbes,
  signal: AbortSignal,
) => post<{ ok: true }>("/correct", { planId, serverName, probes }, signal);
