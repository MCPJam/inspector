import { setTimeout as delay } from "node:timers/promises";
import {
  ApiClient,
  ConnectionConfig,
  Sandbox,
  SandboxNotFoundError,
  type SandboxApiOpts,
} from "e2b";
import {
  getSandboxConnection,
  getSandboxEgressStatus,
  prepareSandboxConnection,
} from "./control-plane-client.js";
import { connectionSettings } from "./connection-settings.js";

/** The control plane owns all wakes; attachment must not create a late wake. */
export class SandboxAttachmentError extends Error {
  constructor(
    public readonly code:
      | "sandbox_policy_unavailable"
      | "sandbox_asleep"
      | "sandbox_attach_failed",
    message: string,
    public readonly httpStatus?: number,
  ) {
    super(message);
    this.name = "SandboxAttachmentError";
  }
}

async function requireReadyPolicy(
  target: { providerComputerId: string; pool: string },
  signal: AbortSignal,
  deadline: number,
): Promise<void> {
  for (;;) {
    signal.throwIfAborted();
    const result = await getSandboxEgressStatus({
      ...target,
      signal,
    });
    if (!result.ok)
      throw new SandboxAttachmentError(
        "sandbox_policy_unavailable",
        "Could not check this sandbox. Try again.",
      );
    if (result.value.ok === true) return;
    if (result.value.reason !== "egress_busy")
      throw new SandboxAttachmentError(
        "sandbox_policy_unavailable",
        "This sandbox cannot run safely. Start a new sandbox.",
      );
    const remaining = Math.min(deadline, result.value.deadline) - Date.now();
    if (!(remaining > 0))
      throw new SandboxAttachmentError(
        "sandbox_policy_unavailable",
        "Sandbox network settings are still being updated. Try again shortly.",
      );
    await delay(Math.min(250, remaining), undefined, { signal });
  }
}

/** Pick only connection fields. The GET response can also contain secret-bearing network rules. */
async function readRunningSandboxConnection(
  sandboxId: string,
  options: SandboxApiOpts,
  preparedByBroker: boolean,
  pool: string,
) {
  const deadline = Date.now() + 60_000;
  const timeout = AbortSignal.timeout(60_000);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;
  signal.throwIfAborted();
  const target = { providerComputerId: sandboxId, pool };
  const responseSettings = await getSandboxConnection(target, signal);
  if (!responseSettings.ok) {
    if (
      responseSettings.status === 409 &&
      responseSettings.code === "sandbox_asleep"
    )
      throw new SandboxAttachmentError(
        "sandbox_asleep",
        "This sandbox is paused. Wake it through MCPJam and try again.",
      );
    if (
      responseSettings.status === 404 &&
      responseSettings.code === "sandbox_not_found"
    )
      throw new SandboxNotFoundError("This sandbox no longer exists.");
    throw new SandboxAttachmentError(
      "sandbox_attach_failed",
      "Could not load this Computer’s connection settings. Try again.",
      responseSettings.status,
    );
  }
  const settings = connectionSettings(responseSettings.value, target);
  // The SDK reads E2B_SANDBOX_URL even when sandboxUrl is an empty string.
  if (pool !== "e2b" && !/^[a-z0-9_-]+$/i.test(sandboxId))
    throw new SandboxAttachmentError(
      "sandbox_attach_failed",
      "Invalid sandbox ID.",
    );
  const routing =
    pool === "e2b"
      ? {}
      : {
          debug: false,
          sandboxUrl: `https://${ConnectionConfig.envdPort}-${sandboxId}.${settings.domain}`,
        };
  if (!preparedByBroker) {
    await requireReadyPolicy(target, signal, deadline);
    const prepared = await prepareSandboxConnection({
      ...target,
      signal,
    });
    if (
      !prepared.ok &&
      prepared.status === 404 &&
      prepared.code === "sandbox_not_found"
    )
      throw new SandboxNotFoundError("This sandbox no longer exists.");
    if (!prepared.ok || prepared.value.ok !== true)
      throw new SandboxAttachmentError(
        "sandbox_policy_unavailable",
        "Could not prepare this sandbox. Try again.",
      );
  }
  const config = new ConnectionConfig({ ...options, ...settings, ...routing });
  const response = await new ApiClient(config).api.GET(
    "/sandboxes/{sandboxID}",
    {
      params: { path: { sandboxID: sandboxId } },
      signal: config.getSignal(options.requestTimeoutMs, signal),
    },
  );
  if (response.response.status === 404)
    throw new SandboxNotFoundError("This sandbox no longer exists.");
  const data = response.data;
  if (
    !response.response.ok ||
    !data ||
    data.sandboxID !== sandboxId ||
    !data.envdAccessToken
  )
    throw new SandboxAttachmentError(
      "sandbox_attach_failed",
      "Could not attach to this sandbox. Try again.",
    );
  if (data.state !== "running")
    throw new SandboxAttachmentError(
      "sandbox_asleep",
      "This sandbox is paused. Wake it through MCPJam and try again.",
    );
  if (data.lifecycle?.autoResume !== false)
    throw new SandboxAttachmentError(
      "sandbox_policy_unavailable",
      "This sandbox cannot run safely. Start a new sandbox.",
    );
  await requireReadyPolicy(target, signal, deadline);
  return {
    ...options,
    ...settings,
    ...routing,
    sandboxId,
    sandboxDomain:
      pool === "e2b" ? (data.domain ?? undefined) : settings.domain,
    envdVersion: data.envdVersion,
    envdAccessToken: data.envdAccessToken,
    privateAppPorts: data.network?.allowPublicTraffic === false,
  };
}

export function attachRunningSandbox(
  sandboxId: string,
  options: SandboxApiOpts = {},
  pool = "e2b",
) {
  return attach(sandboxId, options, false, pool);
}

/** Desktop streaming uses stored origins that cannot authenticate private ports. */
export async function runningSandboxConnection(
  sandboxId: string,
  options: SandboxApiOpts = {},
  pool = "e2b",
): Promise<ConstructorParameters<typeof Sandbox>[0]> {
  const { privateAppPorts, ...connection } = await readRunningSandboxConnection(
    sandboxId,
    options,
    false,
    pool,
  );
  if (privateAppPorts)
    throw new SandboxAttachmentError(
      "sandbox_attach_failed",
      "Hosted Browser cannot connect to this private desktop.",
    );
  return connection;
}

/**
 * Only after the broker acknowledged its wake and network-policy install for
 * this box. GET still verifies lifecycle state, and the final live readiness
 * barrier refuses quarantine or waits for a concurrent policy writer.
 */
export function attachBrokerPreparedSandbox(
  sandboxId: string,
  options: SandboxApiOpts = {},
) {
  return attach(sandboxId, options, true, "e2b");
}

async function attach(
  sandboxId: string,
  options: SandboxApiOpts,
  brokerPrepared: boolean,
  pool: string,
) {
  const { privateAppPorts, ...connection } = await readRunningSandboxConnection(
    sandboxId,
    options,
    brokerPrepared,
    pool,
  );
  return Object.assign(new Sandbox(connection), { privateAppPorts });
}
