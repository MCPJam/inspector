import { request, type FullConfig } from "@playwright/test";
import { chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sanitizeGuestSessionFailureDetails } from "../shared/guest-session-failure";

/** Inherited by workers when they reload the config in their own process. */
export function smokeGuestStorageFile(pid = process.pid) {
  const key = "MCPJAM_E2E_GUEST_STATE_FILE";
  return (process.env[key] ||= join(
    tmpdir(),
    `mcpjam-smoke-guest-${pid}.json`,
  ));
}

export function usesSmokeGuest(target = process.env.PLAYWRIGHT_BASE_URL) {
  return !target || new URL(target).origin === "https://staging.mcpjam.com";
}

/** Fresh browser contexts reuse one guest cookie instead of minting per test. */
export default async function smokeGuestSetup(config: FullConfig) {
  if (!usesSmokeGuest()) return;
  const { baseURL, storageState, extraHTTPHeaders } = config.projects[0].use;
  if (!baseURL || typeof storageState !== "string")
    throw new Error("Smoke tests require a base URL and storage-state file.");
  const origin = new URL(baseURL).origin;
  const deployed = !!process.env.PLAYWRIGHT_BASE_URL;
  if (deployed && !usesSmokeGuest(origin))
    throw new Error("Unexpected deployed smoke target.");
  const client = await request.newContext({
    baseURL,
    extraHTTPHeaders: { ...(deployed ? extraHTTPHeaders : {}), Origin: origin },
    storageState: deployed
      ? undefined
      : {
          cookies: [],
          origins: [
            {
              origin,
              localStorage: [
                {
                  name: "mcpjam.local-access",
                  value:
                    process.env.MCPJAM_SESSION_TOKEN ??
                    "playwright-local-access-credential",
                },
              ],
            },
          ],
        },
  });
  let saved = false;
  try {
    const proof = deployed && process.env.STAGING_GUEST_PROOF;
    const response = await client.post("/api/web/guest-session", {
      ...(proof ? { headers: { "x-mcpjam-staging-proof": proof } } : {}),
      data: {},
      maxRedirects: 0,
    });
    if (!response.ok()) {
      let cause = "";
      if (proof && response.status() === 503) {
        const body = await response.json().catch(() => null);
        const details = sanitizeGuestSessionFailureDetails(body?.details);
        if (details) {
          cause = `; ${details.reason}`;
          if (details.upstreamStatus) cause += ` ${details.upstreamStatus}`;
        }
      }
      throw new Error(
        `Smoke guest setup was refused (HTTP ${response.status()}${cause}).`,
      );
    }
    if (
      proof &&
      response.headers()["x-mcpjam-staging-attempt"] !==
        `${process.env.GITHUB_RUN_ID}:${process.env.GITHUB_RUN_ATTEMPT}`
    )
      throw new Error("Staging did not confirm isolated guest capacity.");
    await client.storageState({ path: storageState });
    await chmod(storageState, 0o600);
    saved = true;
    return () => rm(storageState, { force: true });
  } finally {
    await client.dispose();
    if (!saved) await rm(storageState, { force: true });
  }
}

/** API-driven smoke tests use the same guest identity as browser contexts. */
export async function smokeGuestBearer(baseURL: string, origin: string) {
  const client = await request.newContext({
    baseURL,
    storageState: process.env.MCPJAM_E2E_GUEST_STATE_FILE || undefined,
  });
  try {
    const response = await client.post("/api/web/guest-session", {
      headers: { Origin: origin },
      data: {},
    });
    if (!response.ok()) return undefined;
    const body: unknown = await response.json();
    return body &&
      typeof body === "object" &&
      "token" in body &&
      typeof body.token === "string"
      ? body.token
      : undefined;
  } finally {
    await client.dispose();
  }
}
