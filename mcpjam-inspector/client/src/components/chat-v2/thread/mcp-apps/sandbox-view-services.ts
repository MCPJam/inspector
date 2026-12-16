import { track } from "@/lib/analytics";
import { admissionReasons, type AdmissionReason } from "@/shared/admission-reasons";
import { z } from "zod";
import { SandboxViewAdmissionError } from "@mcpjam/widget-react";
import type {
  PreparedSandboxView,
  PrepareSandboxViewRequest,
  ReleaseSandboxViewRequest,
} from "@mcpjam/sdk/widget-runtime";
import { authFetch } from "@/lib/session-token";
import { HOSTED_MODE } from "@/lib/config";
import { MCPJAM_PLATFORM_SERVER_ID } from "@/shared/mcpjam-agent-widgets.js";
import { buildServerRequest, getCurrentProjectId, getHostedProjectId } from "@/lib/apis/web/context";

const preparedViewSchema = z.object({
  admissionId: z.string().min(1).max(128),
  recoverable: z.boolean().optional(),
  proxyUrl: z.string().url(),
  htmlSha256: z.string().regex(/^[a-f0-9]{64}$/),
  expiresAt: z.number().finite().positive(),
});
const admissionIdSchema = preparedViewSchema.pick({ admissionId: true });

export function createSandboxViewServices(
  forceWeb: () => boolean,
  serverContext: (serverId: string) => Record<string, unknown> = buildServerRequest,
) {
  const endpoints = new Map<string, { endpoint: string; context: Record<string, unknown> }>();
  const prepareSandboxView = async (
    request: PrepareSandboxViewRequest,
    signal?: AbortSignal,
  ): Promise<PreparedSandboxView> => {
    const platform = request.source.serverId === MCPJAM_PLATFORM_SERVER_ID;
    const web = HOSTED_MODE || forceWeb() || platform;
    const endpoint = `/api/${web ? "web/apps" : "apps"}/mcp-apps/view-admissions`;
    const server: Record<string, unknown> = web && !platform
      ? serverContext(request.source.serverId)
      : { projectId: platform ? getHostedProjectId() : getCurrentProjectId() };
    const source = {
      ...request.source,
      serverId: typeof server.serverId === "string" ? server.serverId : request.source.serverId,
    };
    const context = { source, ...server };
    const failure = (status: number | undefined, reason: AdmissionReason) => {
      if (!signal?.aborted) track("app_admission_failed", {
        phase: request.recover ? "recover" : request.admissionId ? "renew" : "open",
        status: status ?? 0,
        reason,
      });
      return new SandboxViewAdmissionError(
        status === undefined || status === 429 || status >= 500, status, reason,
      );
    };
    const response = await authFetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal,
      body: JSON.stringify({
        ...request,
        ...context,
      }),
    }).catch((error: unknown) => {
      if (signal?.aborted) throw error;
      throw failure(undefined, "network_error");
    });
    let value: unknown;
    try {
      value = await response.json();
    } catch (error) {
      if (signal?.aborted) throw error;
      throw failure(response.status, response.ok ? "invalid_response" : "unknown");
    }
    if (!response.ok) {
      const parsed = z.object({
        details: z.object({ admissionReason: z.enum(admissionReasons) }),
      }).safeParse(value);
      throw failure(response.status, parsed.success ? parsed.data.details.admissionReason : "unknown");
    }
    const created = admissionIdSchema.safeParse(value);
    if (created.success) endpoints.set(created.data.admissionId, { endpoint, context });
    try {
      const prepared = preparedViewSchema.parse(value);
      if (prepared.expiresAt <= Date.now()) throw failure(response.status, "expired_response");
      const url = new URL(prepared.proxyUrl);
      const isolatedLocalhost = /^[0-9a-f]{16}\.localhost$/.test(url.hostname) ||
        (z.uuid().safeParse(prepared.admissionId).success &&
          url.hostname === `${prepared.admissionId}.localhost`);
      const loopback = isolatedLocalhost || ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
      if (
        (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
        url.origin === request.hostOrigin || url.username || url.password || url.hash
      ) throw failure(response.status, "unsafe_proxy");
      return prepared;
    } catch (error) {
      if (created.success) {
        void releaseSandboxView(created.data).catch(() => {
          // The server also expires the lease if cleanup is temporarily unavailable.
        });
      }
      if (error instanceof SandboxViewAdmissionError) throw error;
      throw failure(response.status, "invalid_response");
    }
  };
  const releaseSandboxView = async ({ admissionId }: ReleaseSandboxViewRequest) => {
    const admission = endpoints.get(admissionId);
    if (!admission) return;
    try {
      const response = await authFetch(`${admission.endpoint}/${encodeURIComponent(admissionId)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(admission.context),
      });
      if (!response.ok && response.status !== 404) throw new SandboxViewAdmissionError();
    } finally {
      endpoints.delete(admissionId);
    }
  };
  const reportRecovery = (outcome: "attempt" | "approved" | "denied" | "timeout" | "retry" | "unavailable") =>
    track("app_admission_recovery", { outcome });
  return { prepareSandboxView, releaseSandboxView, reportRecovery };
}
