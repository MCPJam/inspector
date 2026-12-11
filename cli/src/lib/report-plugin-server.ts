import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createReportsConnection } from "@mcpjam/sdk/internal/report-plugin";
import { preflightCloudCredentials } from "./cloud-context.js";
import { describeCloudCredential } from "./credential-describe.js";
import { buildPlatformClient } from "./platform-client.js";

export async function createCliReportsServer(version: string, timeoutMs?: number) {
  const server = await createReportsConnection({
    version,
    confirmationKey: randomBytes(32).toString("base64url"),
    resolveClient(caller) {
      // An explicit, invalid key must not silently select the stored account.
      const apiKey = process.env.MCPJAM_API_KEY?.trim();
      const options = apiKey ? { apiKey } : {};
      if (describeCloudCredential(options).credential.source === "missing") {
        throw new Error("Sign in with mcpjam cloud login or supply MCPJAM_API_KEY to the Reports connection, then try again.");
      }
      preflightCloudCredentials(options);
      return buildPlatformClient({ ...options, timeoutMs,
        launcher: { kind: "mcp", ...(caller ? { client: caller } : {}) },
      }).client;
    },
    viewHtml: () => readFile(new URL("./report-app.html", import.meta.url), "utf8"),
  });
  return { server, close: () => server.close() };
}
