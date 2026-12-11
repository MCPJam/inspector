/**
 * The driver process the Python SDK spawns: the `@mcpjam/sdk` engine served
 * over JSON-RPC on stdin and stdout. It exits when stdin closes, so it never
 * outlives the process that started it.
 */
import { drainSdkTelemetry } from "../telemetry.js";
import { RpcConnection } from "./rpc.js";
import { serveDriver } from "./server.js";

// stdout carries the protocol. Anything the engine prints goes to stderr,
// where the client keeps a short tail for error reports.
for (const level of ["log", "info", "debug"] as const) {
  console[level] = (...args: unknown[]) => console.error(...args);
}

const connection = new RpcConnection(process.stdin, process.stdout);
serveDriver(connection);
connection.onClose(() => {
  void drainSdkTelemetry().then(() => process.exit(0));
});
