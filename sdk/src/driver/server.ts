import { readSdkVersion } from "../sdk-version.js";
import { setSdkLanguage } from "../telemetry.js";
import { createDriverContext, type MethodHandlers } from "./context.js";
import { DriverError, DriverErrorCode } from "./errors.js";
import { HandleTable } from "./handles.js";
import { conformanceHandlers } from "./handlers/conformance.js";
import { appsTasksConformanceHandlers } from "./handlers/conformance-apps-tasks.js";
import { evalHandlers } from "./handlers/evals.js";
import { eventsHandlers } from "./handlers/events.js";
import { hostCompatHandlers } from "./handlers/host-compat.js";
import { oauthEmulationHandlers } from "./handlers/oauth-emulation.js";
import { museReadinessHandlers } from "./handlers/muse-readiness.js";
import { functionHandlers } from "./handlers/functions.js";
import { reportingHandlers } from "./handlers/reporting.js";
import { gateHandlers } from "./handlers/gates.js";
import { suiteFileHandlers } from "./handlers/suite-files.js";
import { hostRunnerHandlers } from "./handlers/host-runner.js";
import { mcpClientManagerHandlers } from "./handlers/mcp-client-manager.js";
import {
  DRIVER_PROTOCOL_VERSION,
  protocolMethods,
  type ProtocolMethod,
} from "./protocol/index.js";
import type { RpcConnection } from "./rpc.js";
import { toWire } from "./wire.js";

export type DriverClient = { name: string; version: string };

/**
 * Serves the driver protocol on a connection. Every call is checked against
 * its schema, and every result is converted to plain JSON.
 */
export function serveDriver(connection: RpcConnection): {
  handles: HandleTable;
  client(): DriverClient | undefined;
} {
  const handles = new HandleTable();
  const ctx = createDriverContext(connection, handles);
  let client: DriverClient | undefined;

  const handlers: MethodHandlers<ProtocolMethod> = {
    async "driver.hello"({ protocolVersion, client: hello }) {
      if (protocolVersion !== DRIVER_PROTOCOL_VERSION) {
        throw new DriverError(
          DriverErrorCode.ProtocolMismatch,
          `This driver speaks protocol ${DRIVER_PROTOCOL_VERSION}, not ${protocolVersion}. Install matching versions of the client and the driver.`,
          { expected: DRIVER_PROTOCOL_VERSION, received: protocolVersion }
        );
      }
      client = hello;
      // The SDK's usage events say which SDK ran them (decision D40).
      if (hello.name === "python") setSdkLanguage("python");
      return {
        protocolVersion: DRIVER_PROTOCOL_VERSION,
        sdkVersion: readSdkVersion(),
        nodeVersion: process.versions.node,
      };
    },
    async "driver.release"({ handles: ids }) {
      for (const id of ids) handles.release(id);
      return null;
    },
    ...mcpClientManagerHandlers,
    ...hostRunnerHandlers,
    ...evalHandlers,
    ...eventsHandlers,
    ...hostCompatHandlers,
    ...oauthEmulationHandlers,
    ...museReadinessHandlers,
    ...gateHandlers,
    ...functionHandlers,
    ...reportingHandlers,
    ...suiteFileHandlers,
    ...conformanceHandlers,
    ...appsTasksConformanceHandlers,
  };

  for (const method of Object.keys(protocolMethods) as ProtocolMethod[]) {
    const { params: schema } = protocolMethods[method];
    const handler = handlers[method] as (
      params: unknown,
      context: typeof ctx,
      abortSignal: AbortSignal
    ) => Promise<unknown>;
    connection.handle(method, async (raw, { abortSignal }) => {
      if (client === undefined && method !== "driver.hello") {
        throw new DriverError(
          DriverErrorCode.NotInitialized,
          `Call driver.hello before ${method}.`
        );
      }
      const parsed = schema.safeParse(raw ?? {});
      if (!parsed.success) {
        throw new DriverError(
          DriverErrorCode.InvalidParams,
          `Invalid params for ${method}: ${parsed.error.message}`,
          { issues: toWire(parsed.error.issues) as Record<string, unknown> }
        );
      }
      return toWire(await handler(parsed.data, ctx, abortSignal));
    });
  }

  return { handles, client: () => client };
}
