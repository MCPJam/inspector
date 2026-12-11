import type { Command } from "commander";
import { declareMcpjamUse } from "../lib/deployment-preflight.js";
import { getGlobalOptions } from "../lib/server-config.js";
import { listAccountOrganizations } from "../lib/account-organizations.js";
import { usageError, writeResult } from "../lib/output.js";
import { runPlatformLogin, runPlatformLogout } from "../lib/platform-auth.js";
import { exitInterrupted, recordLoginPhase } from "../lib/telemetry.js";
import {
  platformOptionsOf,
  runPlatformOperation,
} from "../lib/platform-command.js";
import {
  resolveCliDeployment,
  resolvePlatformExtraHeaders,
} from "../lib/platform-client.js";

export function registerAuthCommands(program: Command): void {
  // Signing in replaces the saved login, so that login never blocks it: its
  // server is only the default when nothing else names one.
  declareMcpjamUse(program.command("login"), { credential: "none" })
    .description(
      "Log in to MCPJam Cloud. Opens your browser for OAuth and stores the session locally."
    )
    .option("--no-browser", "Print the login URL instead of opening a browser")
    .action(async (options, command) => {
      const globalOptions = getGlobalOptions(command);
      const platform = platformOptionsOf(command);
      if (platform.apiKey?.trim()) {
        throw usageError(
          "`mcpjam cloud login` uses browser OAuth. Pass --api-key to other cloud commands, or set MCPJAM_API_KEY."
        );
      }
      const { apiUrl } = resolveCliDeployment({
        apiUrl: platform.apiUrl,
        credential: "none",
      });
      const headers = resolvePlatformExtraHeaders(platform);

      const printUrl = options.browser === false;
      const cancellation = new AbortController();
      let interruption: Promise<void> | undefined;
      const interrupt = () => {
        cancellation.abort();
        const exiting = exitInterrupted();
        interruption ??= exiting;
      };
      process.on("SIGINT", interrupt);
      const result = await runPlatformLogin(
        {
          origin: new URL(apiUrl).origin,
          apiUrl,
          ...(headers ? { headers } : {}),
        },
        {
          quiet: globalOptions.quiet,
          signal: cancellation.signal,
          onPhase: (phase) =>
            recordLoginPhase(
              phase,
              phase === "waiting_for_callback"
                ? (printUrl ? "printed" : "opened")
                : undefined
            ),
          ...(printUrl
            ? {
                openUrl: async (url: string) => {
                  process.stderr.write(
                    `Open this URL in your browser to continue:\n\n  ${url}\n\n`
                  );
                },
              }
            : {}),
        }
      )
        .catch(async (error: unknown) => {
          if (!interruption) throw error;
          await interruption;
        })
        .finally(() => process.off("SIGINT", interrupt));
      if (!result) return;

      writeResult(
        {
          status: "logged_in",
          issuer: result.issuer,
          apiUrl: result.apiUrl,
          authFile: result.authFilePath,
          ...(result.email !== undefined ? { email: result.email } : {}),
          ...(result.organizations !== undefined
            ? { organizations: result.organizations }
            : {}),
          ...(result.expiresAt !== undefined
            ? { expiresAt: new Date(result.expiresAt).toISOString() }
            : {}),
        },
        globalOptions.format
      );
    });

  // Clears the local login and contacts no server, so no address blocks it.
  declareMcpjamUse(program.command("logout"), { when: () => false })
    .description("Remove the stored MCPJam Cloud login.")
    .action(async (_options, command) => {
      const globalOptions = getGlobalOptions(command);
      const result = await runPlatformLogout();

      writeResult(
        {
          status: result.loggedOut ? "logged_out" : "not_logged_in",
          authFile: result.authFilePath,
        },
        globalOptions.format
      );

      const envKey = process.env.MCPJAM_API_KEY?.trim();
      if (
        envKey &&
        !envKey.startsWith("mcpjam_") &&
        globalOptions.format === "human" &&
        !globalOptions.quiet
      ) {
        process.stderr.write(
          "MCPJAM_API_KEY is still set, so this CLI remains authenticated after logout.\n"
        );
      }
    });

  program
    .command("whoami")
    .description("Show the MCPJam Cloud account behind the current credentials.")
    .action(async (_options, command) => {
      const globalOptions = getGlobalOptions(command);
      const result = await runPlatformOperation(
        platformOptionsOf(command),
        globalOptions.timeout,
        async ({ client, credentialKind, signal }) => {
          const me = await client.getMe({ signal });
          return {
            id: me.id,
            email: me.email,
            name: me.name,
            organizations: await listAccountOrganizations(client, signal),
            credential: credentialKind,
          };
        },
        { announce: false, quiet: globalOptions.quiet }
      );

      writeResult(result, globalOptions.format);
    });
}
