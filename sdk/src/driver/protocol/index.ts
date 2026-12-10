import { z } from "zod";

import { conformanceMethods } from "./conformance.js";
import { appsTasksConformanceMethods } from "./conformance-apps-tasks.js";
import { evalMethods } from "./evals.js";
import { eventsMethods } from "./events.js";
import { hostCompatMethods } from "./host-compat.js";
import { oauthEmulationMethods } from "./oauth-emulation.js";
import { museReadinessMethods } from "./muse-readiness.js";
import { gateMethods } from "./gates.js";
import { functionMethods } from "./functions.js";
import { reportingMethods } from "./reporting.js";
import { suiteFileMethods } from "./suite-files.js";
import { hostRunnerMethods } from "./host-runner.js";
import { mcpClientManagerMethods } from "./mcp-client-manager.js";

/**
 * The driver protocol version. A client sends it in `driver.hello`, and the
 * driver refuses any other. Bump it whenever a method's params or result
 * change incompatibly.
 */
export const DRIVER_PROTOCOL_VERSION = "1";

export const driverMethods = {
  "driver.hello": {
    params: z
      .object({
        protocolVersion: z.string(),
        client: z.object({ name: z.string(), version: z.string() }).strict(),
      })
      .strict(),
    result: z.object({
      protocolVersion: z.string(),
      sdkVersion: z.string(),
      nodeVersion: z.string(),
    }),
  },
  "driver.release": {
    params: z.object({ handles: z.array(z.string()) }).strict(),
    result: z.null(),
  },
} as const;

/**
 * Every method the driver serves. `protocol.schema.json` is generated from
 * this map, and the Python SDK is generated from that file.
 */
export const protocolMethods = {
  ...driverMethods,
  ...mcpClientManagerMethods,
  ...hostRunnerMethods,
  ...evalMethods,
  ...eventsMethods,
  ...hostCompatMethods,
  ...oauthEmulationMethods,
  ...museReadinessMethods,
  ...gateMethods,
  ...functionMethods,
  ...reportingMethods,
  ...suiteFileMethods,
  ...conformanceMethods,
  ...appsTasksConformanceMethods,
} as const;

export type ProtocolMethod = keyof typeof protocolMethods;

/** The callback the driver sends to the client while a method runs. */
export const callbackInvoke = z
  .object({
    callbackId: z.string(),
    args: z.array(z.unknown()),
    /** The client request that caused this callback, if any. */
    causedBy: z.union([z.string(), z.number()]).optional(),
  })
  .strict();
