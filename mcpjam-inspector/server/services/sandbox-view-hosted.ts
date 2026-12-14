import { AdmissionFailure } from "./admission-failure.js";
import type { LeaseState } from "../../shared/admission-reasons.js";
import type { SandboxViewOwner } from "./sandbox-view-owner.js";
import { sandboxViewOriginLabel } from "./sandbox-view-origin.js";
import { ErrorCode, WebRouteError } from "../routes/web/errors.js";
import { reportRouteFailure } from "../utils/route-error-report.js";
import type { PreparedSandboxView } from "@mcpjam/sdk/widget-runtime";
import { SANDBOX_HOSTS } from "../config.js";
import { sandboxOriginOf } from "../../shared/sandbox-origin.js";
import {
  getServiceCredential,
  INSPECTOR_SERVICE_TOKEN_HEADER,
} from "./service-credential.js";
import {
  sandboxViewLeaseSchema,
  validateSandboxViewLease,
  type SandboxViewLease,
  type SandboxViewLeaseInput,
} from "./sandbox-view-lease.js";
import {
  checkedSandboxPolicy,
  resolveSandboxViewPolicy,
  sandboxDigest,
  sandboxSourceDigest,
  sealSandboxViewCapability,
  type SandboxViewInput,
} from "./sandbox-view-policy.js";

function unavailable(error: unknown): never {
  reportRouteFailure("App document lease service failed", error, {
    source: "apps.view-lease",
    hop: "mcpjam_internal",
  });
  throw new WebRouteError(
    503,
    ErrorCode.INTERNAL_ERROR,
    "App documents are temporarily unavailable. Try again.",
  );
}
async function service(
  operation: "recover" | "create" | "read" | "renew" | "release",
  body: unknown,
  onMiss?: (state: LeaseState) => void,
): Promise<unknown> {
  const base = process.env.CONVEX_HTTP_URL;
  const credential = getServiceCredential();
  if (!base || !credential)
    throw new WebRouteError(
      503,
      ErrorCode.INTERNAL_ERROR,
      "Hosted App document leases are not configured.",
    );
  const response = await fetch(
    `${base}/internal/v1/sandbox-view-leases/${operation}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        [INSPECTOR_SERVICE_TOKEN_HEADER]: credential,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    },
  ).catch(unavailable);
  if (response.status === 409) {
    let result: unknown;
    try {
      result = await response.json();
    } catch {
      if (operation === "read") return null;
      throw new WebRouteError(409, ErrorCode.CONFLICT,
        "App document lease is unavailable. Reopen the App and try again.", { admissionReason: "lease_conflict" });
    }
    const code = result && typeof result === "object" && "code" in result ? result.code : undefined;
    if (operation === "read") {
      const state = code === "SANDBOX_VIEW_LEASE_UNAVAILABLE" && result && typeof result === "object" && "leaseState" in result
        ? result.leaseState : undefined;
      if (state === "closed" || state === "expired" || state === "missing") onMiss?.(state);
      return null;
    }
    const admissionReason = code === "SANDBOX_VIEW_LEASE_LIMIT"
      ? "too_many_views" : code === "SANDBOX_VIEW_LEASE_UNAVAILABLE"
      ? "admission_inactive" : "lease_conflict";
    throw new WebRouteError(409, ErrorCode.CONFLICT,
      "App document lease is unavailable. Reopen the App and try again.", { admissionReason });
  }
  if (!response.ok)
    throw new WebRouteError(
      503,
      ErrorCode.INTERNAL_ERROR,
      "App document lease is unavailable. Reopen the App and try again.",
    );
  return response.json().catch(unavailable);
}
function unpack(value: unknown): SandboxViewLease {
  if (!value || typeof value !== "object" || !("lease" in value))
    unavailable(new Error("Hosted App document lease response is invalid"));
  const parsed = sandboxViewLeaseSchema.safeParse(value.lease);
  if (!parsed.success)
    unavailable(new Error("Hosted App document lease schema is invalid"));
  return validateSandboxViewLease(parsed.data);
}
/**
 * The sandbox origin the browser is served (`getInspectorClientRuntimeConfig`):
 * a valid MCPJAM_SANDBOX_ORIGIN, else the build-time value. Empty when this
 * process has no hosted sandbox to put App documents under.
 */
export function configuredSandboxOrigin(): string | undefined {
  return (
    sandboxOriginOf(process.env.MCPJAM_SANDBOX_ORIGIN) ??
    process.env.VITE_MCPJAM_SANDBOX_ORIGIN
  );
}
function viewOrigin(label: string): string {
  const configured = configuredSandboxOrigin();
  if (!configured)
    throw new AdmissionFailure("configuration_error", "Configure the hosted App sandbox origin before opening Apps");
  const base = new URL(configured);
  if (
    base.protocol !== "https:" ||
    base.origin !== configured ||
    !SANDBOX_HOSTS.has(base.hostname)
  )
    throw new AdmissionFailure("configuration_error", "The hosted App sandbox origin is not allowed");
  return `https://v-${label}.${base.hostname}`;
}
function response(
  input: SandboxViewInput,
  lease: SandboxViewLease,
): PreparedSandboxView {
  const claim = sealSandboxViewCapability(
    lease.keyHash,
    lease.identityHash,
    lease.viewOrigin,
  );
  return {
    admissionId: input.viewInstanceId,
    recoverable: true,
    proxyUrl: `${lease.viewOrigin}/api/web/apps/mcp-apps/sandbox-proxy?view_token=${claim}`,
    htmlSha256: lease.htmlHash,
    expiresAt: lease.expiresAt,
  };
}
export async function prepareHostedSandboxView(
  input: SandboxViewInput,
  { ownerHash, originOwner }: SandboxViewOwner,
): Promise<PreparedSandboxView> {
  const keyHash = sandboxDigest(
    JSON.stringify([ownerHash, input.viewInstanceId]),
  );
  let leaseState: LeaseState | undefined;
  const found = await service("read", { keyHash, ownerHash }, (state) => { leaseState = state; });
  const existing = found ? unpack(found) : undefined;
  if (input.recover && input.admissionId !== input.viewInstanceId)
    throw new AdmissionFailure("invalid_request", "Invalid recovery request");
  const recovering = input.recover && leaseState === "expired";
  if (!existing && input.admissionId && !recovering)
    throw new AdmissionFailure("admission_inactive", "App admission is no longer active; reopen the App", leaseState);
  const policy = checkedSandboxPolicy(
    `${resolveSandboxViewPolicy(input, ownerHash, existing !== undefined || recovering)}, frame-ancestors 'self' ${input.hostOrigin}`,
  );
  const expected: SandboxViewLeaseInput = {
    keyHash,
    ownerHash,
    sourceHash: sandboxSourceDigest(input.source),
    htmlHash: sandboxDigest(input.html),
    policyHash: sandboxDigest(policy),
    hostOrigin: input.hostOrigin,
    // Leases created before stable origins keep their original document URL.
    viewOrigin:
      existing?.viewOrigin ??
      viewOrigin(sandboxViewOriginLabel(originOwner, input.source.serverId)),
    policy,
  };
  if (existing) {
    for (const key of Object.keys(expected) as Array<
      keyof SandboxViewLeaseInput
    >)
      if (existing[key] !== expected[key])
        throw new AdmissionFailure("admission_changed", "App admission changed; reopen the App");
    const renewed = unpack(
      await service("renew", {
        keyHash,
        ownerHash,
        identityHash: existing.identityHash,
      }),
    );
    if (renewed.identityHash !== existing.identityHash)
      throw new AdmissionFailure("admission_changed", "App admission identity changed while renewing");
    return response(input, renewed);
  }
  const created = unpack(await service(recovering ? "recover" : "create", expected));
  for (const key of Object.keys(expected) as Array<keyof SandboxViewLeaseInput>)
    if (created[key] !== expected[key])
      throw new AdmissionFailure("invalid_lease", "Hosted App document lease differs from its admission");
  return response(input, created);
}
export async function readHostedSandboxView(
  keyHash: string,
  identityHash: string,
): Promise<SandboxViewLease | undefined> {
  const result = await service("read", { keyHash, identityHash });
  return result ? unpack(result) : undefined;
}
export async function releaseHostedSandboxView(
  admissionId: string,
  ownerHash: string,
): Promise<void> {
  const keyHash = sandboxDigest(JSON.stringify([ownerHash, admissionId]));
  const result = await service("read", { keyHash, ownerHash });
  if (!result) return;
  const lease = unpack(result);
  await service("release", {
    keyHash,
    ownerHash,
    identityHash: lease.identityHash,
  });
}
