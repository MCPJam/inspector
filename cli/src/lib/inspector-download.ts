import type { Command } from "commander";
import type { InspectorStartOptions } from "@mcpjam/sdk/internal/inspector";
import { getGlobalOptions } from "./server-config.js";

// A cold npm cache needs time to install Inspector. Keep request, rendering
// and local-script timeouts separate and respect an explicit --timeout.
export function inspectorDownload(command: Command): InspectorStartOptions["download"] {
  const { timeout, quiet } = getGlobalOptions(command, 180_000);
  return {
    timeoutMs: timeout,
    onStart() {
      if (!quiet) {
        process.stderr.write(
          "Starting Inspector with npx. The first run may download @mcpjam/inspector@latest.\n",
        );
      }
    },
  };
}
