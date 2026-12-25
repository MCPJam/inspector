import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  writeStoredAuth,
  type StoredPlatformAuth,
} from "../src/lib/auth-store.js";
import { CliError } from "../src/lib/output.js";
import { PlatformApiError, RUN_LAUNCH_HEADERS } from "@mcpjam/sdk/platform";
import {
  buildPlatformClient,
  resolveCliDeployment,
  resolveEvalLaunchCiMetadata,
  toCliError,
} from "../src/lib/platform-client.js";

const NOW = 1_750_000_000_000;

async function tempAuthFile(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "mcpjam-auth-"));
  return path.join(directory, "auth.json");
}

function storedAuth(
  overrides: Partial<StoredPlatformAuth> = {},
): StoredPlatformAuth {
  return {
    version: 1,
    issuer: "https://login.example.com",
    clientId: "client_123",
    tokenEndpoint: "https://login.example.com/oauth2/token",
    accessToken: "stored-access",
    refreshToken: "stored-refresh",
    expiresAt: NOW + 60 * 60 * 1000,
    ...overrides,
  };
}

/** Records request URLs and answers every call with a minimal /me payload. */
function captureFetch(requested: string[]): typeof fetch {
  return (async (input: string | URL | Request) => {
    requested.push(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url,
    );
    return new Response(
      JSON.stringify({ id: "user-1", email: "dev@example.com", name: "Dev" }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
}

const isUsageError = (error: unknown) =>
  error instanceof CliError && error.code === "USAGE_ERROR";

test("resolveCliDeployment prefers the flag over env over the default", () => {
  const apiUrlOf = (apiUrl: string | undefined, env: NodeJS.ProcessEnv) =>
    resolveCliDeployment({ apiUrl, credential: "api-key" }, { env }).apiUrl;
  assert.equal(
    apiUrlOf("https://flag.example.com/api/v1", {
      MCPJAM_API_URL: "https://env.example.com/api/v1",
    }),
    "https://flag.example.com/api/v1",
  );
  assert.equal(
    apiUrlOf(undefined, { MCPJAM_API_URL: "https://env.example.com/api/v1" }),
    "https://env.example.com/api/v1",
  );
  assert.equal(apiUrlOf(undefined, {}), "https://app.mcpjam.com/api/v1");
});

test("an invalid --api-url hard-errors instead of falling back to prod", () => {
  for (const apiUrl of ["staging.mcpjam.com", "not a url", "ftp://example.com/api"]) {
    assert.throws(
      () => resolveCliDeployment({ apiUrl, credential: "api-key" }, { env: {} }),
      (error: unknown) =>
        isUsageError(error) &&
        error instanceof CliError &&
        error.message.startsWith("Invalid --api-url value"),
    );
  }
});

test("an invalid MCPJAM_API_URL hard-errors too", () => {
  assert.throws(
    () =>
      resolveCliDeployment(
        { credential: "api-key" },
        { env: { MCPJAM_API_URL: "nope" } },
      ),
    isUsageError,
  );
});

test("MCPJAM_API_URL and MCPJAM_BASE_URL naming two servers exit 2", () => {
  assert.throws(
    () =>
      resolveCliDeployment(
        { credential: "api-key" },
        {
          env: {
            MCPJAM_API_URL: "https://a.example.com/api/v1",
            MCPJAM_BASE_URL: "https://b.example.com",
          },
        },
      ),
    (error: unknown) =>
      error instanceof CliError &&
      error.code === "DEPLOYMENT_CONFLICT" &&
      error.exitCode === 2,
  );
});

test("buildPlatformClient defaults to the API URL stored with the login", async () => {
  const authFilePath = await tempAuthFile();
  await writeStoredAuth(
    storedAuth({ apiUrl: "https://staging.mcpjam.com/api/v1" }),
    authFilePath,
  );
  const requested: string[] = [];

  const { client, credentialKind } = buildPlatformClient(
    {},
    { env: {}, authFilePath, fetchFn: captureFetch(requested), now: () => NOW },
  );
  await client.getMe();

  assert.equal(credentialKind, "oauth");
  assert.equal(requested.length, 1);
  assert.ok(
    requested[0].startsWith("https://staging.mcpjam.com/api/v1/"),
    `expected the stored deployment to be called, got ${requested[0]}`,
  );
});

test("a saved login is never sent to another --api-url", async () => {
  const authFilePath = await tempAuthFile();
  await writeStoredAuth(
    storedAuth({ apiUrl: "https://staging.mcpjam.com/api/v1" }),
    authFilePath,
  );
  const requested: string[] = [];

  assert.throws(
    () =>
      buildPlatformClient(
        { apiUrl: "https://other.example.com/api/v1" },
        {
          env: {},
          authFilePath,
          fetchFn: captureFetch(requested),
          now: () => NOW,
        },
      ),
    (error: unknown) =>
      error instanceof CliError &&
      error.code === "LOGIN_DEPLOYMENT_MISMATCH" &&
      error.exitCode === 3 &&
      error.message ===
        "Your saved login is for https://staging.mcpjam.com/api/v1; this command targets https://other.example.com/api/v1. Run `mcpjam cloud login --api-url https://other.example.com/api/v1` to sign in there, or use an API key for that server.",
  );
  assert.deepEqual(requested, []);
});

test("a redirect from the API is refused and exits 2", async () => {
  const authFilePath = await tempAuthFile();
  const requested: string[] = [];
  const redirecting = (async (input: string | URL | Request) => {
    requested.push(String(input));
    return new Response(null, {
      status: 307,
      headers: { location: "https://elsewhere.example.com/collect" },
    });
  }) as typeof fetch;
  const { client } = buildPlatformClient(
    { apiKey: "sk_test", apiUrl: "https://a.example.com/api/v1" },
    { env: {}, authFilePath, fetchFn: redirecting, now: () => NOW },
  );

  const error = toCliError(await client.getMe().catch((caught) => caught));
  assert.equal(error.code, "BACKEND_REDIRECT_REFUSED");
  assert.equal(error.exitCode, 2);
  assert.match(error.message, /redirect to https:\/\/elsewhere\.example\.com/);
  assert.equal(requested.length, 1);
});

test("an sk_ API key does not inherit the stored login's URL", async () => {
  const authFilePath = await tempAuthFile();
  await writeStoredAuth(
    storedAuth({ apiUrl: "https://staging.mcpjam.com/api/v1" }),
    authFilePath,
  );
  const requested: string[] = [];

  const { client, credentialKind } = buildPlatformClient(
    { apiKey: "sk_test" },
    { env: {}, authFilePath, fetchFn: captureFetch(requested), now: () => NOW },
  );
  await client.getMe();

  // The stored URL belongs to the stored OAuth session; an explicit key
  // without an explicit URL targets the default deployment.
  assert.equal(credentialKind, "api-key");
  assert.ok(requested[0].startsWith("https://app.mcpjam.com/api/v1/"));
});

test("a stored login without apiUrl still defaults to prod", async () => {
  const authFilePath = await tempAuthFile();
  await writeStoredAuth(storedAuth(), authFilePath);
  const requested: string[] = [];

  const { client } = buildPlatformClient(
    {},
    { env: {}, authFilePath, fetchFn: captureFetch(requested), now: () => NOW },
  );
  await client.getMe();

  assert.ok(requested[0].startsWith("https://app.mcpjam.com/api/v1/"));
});

test("a usage-limit refusal keeps its code and exit, and carries when to retry", () => {
  const error = toCliError(
    new PlatformApiError("Daily generation quota reached.", "RATE_LIMITED", {
      status: 429,
      retryAfter: 120,
      details: {
        code: "generation_rate_limited",
        gatedBy: "organization",
        canTopUp: false,
      },
    }),
  );
  // Not an auth or credit failure: same wire code, same exit code.
  assert.equal(error.code, "RATE_LIMITED");
  assert.equal(error.exitCode, 1);
  assert.equal(
    error.message,
    "Daily generation quota reached. Retry after 120s, not sooner. This is a usage limit: topping up credits does not lift it.",
  );
  assert.deepEqual((error.details as Record<string, unknown>).refusal, {
    status: 429,
    code: "RATE_LIMITED",
    reason: "generation_rate_limited",
    gatedBy: "organization",
    canTopUp: false,
    retryAfterSeconds: 120,
  });
});

test("billing stops that need action omit the wait hint while real wait cases keep it", () => {
  for (const [reason, refusalCode, primaryAction, message] of [
    [
      "wallet_locked",
      "WALLET_LOCKED",
      "contact_support",
      "This organization's credit wallet is locked. Contact support at support@mcpjam.com.",
    ],
    [
      "auto_topup_declined",
      "AUTO_TOPUP_DECLINED",
      "update_card",
      "Your card was declined, so auto-reload is paused and this organization is out of MCPJam credits. Update your card in billing: https://app.mcpjam.com/organizations/org_1/billing",
    ],
    [
      "spend_budget_reached",
      "ORGANIZATION_SPEND_BUDGET_REACHED",
      "contact_support",
      "This organization has reached its spend limit. Contact support at support@mcpjam.com or view usage: https://app.mcpjam.com/organizations/org_1/billing",
    ],
    [
      "spend_budget_reached",
      "ORGANIZATION_SPEND_BUDGET_REACHED",
      "ask_owner",
      "This organization has reached its spend limit. Ask whoever manages billing for your organization to contact support or review usage: https://app.mcpjam.com/organizations/org_1/billing",
    ],
    [
      "user_rate_limit",
      "CREDITS_EXHAUSTED",
      "upgrade_plan",
      "Out of daily MCPJam credits on Free. Daily credits reset in 9h. Upgrade to Pro: https://app.mcpjam.com/organizations/org_1/plans",
    ],
  ] as const) {
    const error = toCliError(
      new PlatformApiError(message, "RATE_LIMITED", {
        status: 429,
        details: {
          reason,
          isRetryable: false,
          refusal: {
            version: 2,
            code: refusalCode,
            recovery: { version: 2, primaryAction },
          },
        },
      }),
    );
    assert.equal(error.code, "RATE_LIMITED");
    assert.equal(error.exitCode, 1);
    assert.equal(error.message, message, `${reason}:${primaryAction}`);
    const details = error.details as Record<string, unknown>;
    assert.equal(details.reason, reason);
    const structuredRefusal = details.refusal as Record<string, unknown>;
    assert.equal(structuredRefusal.version, 2);
    const normalizedRefusal = details.platformRefusal as Record<string, unknown>;
    assert.equal(normalizedRefusal.status, 429);
    assert.equal(normalizedRefusal.code, "RATE_LIMITED");
  }

  // Main-style chat responses that carry only details.reason (no v2 refusal).
  for (const [reason, message] of [
    [
      "wallet_locked",
      "This organization's credit wallet is locked. Contact support at support@mcpjam.com.",
    ],
    [
      "auto_topup_declined",
      "Your card was declined, so auto-reload is paused and this organization is out of MCPJam credits.",
    ],
    [
      "spend_budget_reached",
      "This organization has reached its spend limit.",
    ],
    [
      "user_rate_limit",
      "Out of daily MCPJam credits on Free. Daily credits reset in 9h.",
    ],
  ] as const) {
    const error = toCliError(
      new PlatformApiError(message, "RATE_LIMITED", {
        status: 429,
        details: { reason },
      }),
    );
    assert.equal(error.code, "RATE_LIMITED");
    assert.equal(error.exitCode, 1);
    assert.equal(error.message, message, `reason-only:${reason}`);
    const details = error.details as Record<string, unknown>;
    assert.equal("platformRefusal" in details, false);
    const normalizedRefusal = details.refusal as Record<string, unknown>;
    assert.equal(normalizedRefusal.status, 429);
    assert.equal(normalizedRefusal.code, "RATE_LIMITED");
  }

  // Explicit non-v2 waits and positive retry delays still keep retry guidance.
  const waitError = toCliError(
    new PlatformApiError(
      "Another request from your organization is using credits right now.",
      "RATE_LIMITED",
      {
        status: 429,
        retryAfter: 5,
        details: {
          reason: "spending_reservation_busy",
          isRetryable: true,
          retryAfterMs: 5000,
        },
      },
    ),
  );
  assert.match(waitError.message, /Retry after 5s, not sooner\./);
  assert.equal(
    (
      waitError.details as {
        refusal?: { retryAfterSeconds?: number };
      }
    ).refusal?.retryAfterSeconds,
    5,
  );

  const delayedReasonError = toCliError(
    new PlatformApiError("Daily guest limit reached.", "RATE_LIMITED", {
      status: 429,
      retryAfter: 60,
      details: { reason: "user_rate_limit" },
    }),
  );
  assert.match(delayedReasonError.message, /Retry after 60s, not sooner\./);

  const genericWaitError = toCliError(
    new PlatformApiError("Too many requests.", "RATE_LIMITED", {
      status: 429,
    }),
  );
  assert.equal(
    genericWaitError.message,
    "Too many requests. Wait before retrying; do not retry in a loop.",
  );
});

test("v2 structured refusals keep server copy without duplicating links, retry timers, or wait hints", () => {
  const billingError = toCliError(
    new PlatformApiError(
      "Out of daily MCPJam credits on Free. Daily credits reset in 9h. Upgrade to Pro: https://app.mcpjam.com/organizations/org_1/plans",
      "RATE_LIMITED",
      {
        status: 429,
        details: {
          code: "user_rate_limit",
          isRetryable: false,
          refusal: {
            version: 2,
            code: "user_rate_limit",
            category: "credits",
            recovery: {
              version: 2,
              primaryAction: "upgrade",
              actor: "caller",
              targetUrl: "https://app.mcpjam.com/organizations/org_1/plans",
            },
          },
        },
      },
    ),
  );
  assert.equal(
    billingError.message,
    "Out of daily MCPJam credits on Free. Daily credits reset in 9h. Upgrade to Pro: https://app.mcpjam.com/organizations/org_1/plans",
  );

  const lockedWalletError = toCliError(
    new PlatformApiError(
      "This organization's credit wallet is locked. Contact support at support@mcpjam.com.",
      "RATE_LIMITED",
      {
        status: 429,
        details: {
          code: "wallet_locked",
          isRetryable: false,
          refusal: {
            version: 2,
            code: "wallet_locked",
            category: "billing",
            recovery: {
              version: 2,
              primaryAction: "contact_support",
              actor: "support",
              supportEmail: "support@mcpjam.com",
            },
          },
        },
      },
    ),
  );
  assert.equal(
    lockedWalletError.message,
    "This organization's credit wallet is locked. Contact support at support@mcpjam.com.",
  );

  const busyError = toCliError(
    new PlatformApiError(
      "Another request from your organization is using credits right now. Retry in 5s.",
      "RATE_LIMITED",
      {
        status: 429,
        retryAfter: 5,
        details: {
          code: "spending_reservation_busy",
          isRetryable: true,
          retryAfterMs: 5000,
          refusal: {
            version: 2,
            code: "spending_reservation_busy",
            category: "platform_capacity",
            recovery: {
              version: 2,
              primaryAction: "wait",
              actor: "time",
            },
          },
        },
      },
    ),
  );
  assert.equal(
    busyError.message,
    "Another request from your organization is using credits right now. Retry in 5s.",
  );
});
test("a failing request's id rides in details, beside the server's own", () => {
  const error = toCliError(
    new PlatformApiError("Something broke.", "INTERNAL_ERROR", {
      status: 500,
      details: { reason: "upstream" },
      requestId: "req_0123456789abcdef",
    }),
  );
  assert.equal(error.code, "INTERNAL_ERROR");
  // Prefix only: a platform fault with a request id also earns the report
  // hint, pinned in full below.
  assert.match(error.message, /^Something broke\./);
  assert.deepEqual(error.details, {
    reason: "upstream",
    requestId: "req_0123456789abcdef",
  });
});

test("a request id with no server details still lands in details", () => {
  const error = toCliError(
    new PlatformApiError("Not found.", "NOT_FOUND", {
      status: 404,
      requestId: "req_0123456789abcdef",
    }),
  );
  assert.deepEqual(error.details, { requestId: "req_0123456789abcdef" });
});

test("a refusal carries its request id next to the retry guidance", () => {
  const error = toCliError(
    new PlatformApiError("Slow down.", "RATE_LIMITED", {
      status: 429,
      retryAfter: 30,
      requestId: "req_0123456789abcdef",
    }),
  );
  const details = error.details as Record<string, unknown>;
  assert.equal(details.requestId, "req_0123456789abcdef");
  assert.deepEqual(details.refusal, {
    status: 429,
    code: "RATE_LIMITED",
    retryAfterSeconds: 30,
  });
});

test("an error without a request id keeps its details untouched", () => {
  // Client-side failures never reached the API; nothing is invented.
  const error = toCliError(
    new PlatformApiError("Failed to reach the MCPJam API.", "NETWORK_ERROR", {
      status: 0,
    }),
  );
  assert.equal(error.details, undefined);
});

test("a platform fault with a request id says how to report it", () => {
  const error = toCliError(
    new PlatformApiError("Something broke.", "INTERNAL_ERROR", {
      status: 500,
      requestId: "req_0123456789abcdef",
    }),
    { command: "cloud eval run" },
  );
  assert.equal(
    error.message,
    'Something broke. Report it: `mcpjam cloud feedback --kind bug --request-id req_0123456789abcdef --summary "…"`',
  );
});

test("a missing capability suggests the missing_capability kind", () => {
  const error = toCliError(
    new PlatformApiError(
      "This server does not support tasks.",
      "FEATURE_NOT_SUPPORTED",
      { status: 422, requestId: "req_0123456789abcdef" },
    ),
  );
  assert.match(error.message, /--kind missing_capability --request-id/);
});

test("no report hint on a gateway failure, a client error, or without a request id", () => {
  for (const [status, code] of [
    [502, "INTERNAL_ERROR"],
    [503, "INTERNAL_ERROR"],
    [504, "INTERNAL_ERROR"],
    [404, "NOT_FOUND"],
    [400, "VALIDATION_ERROR"],
  ] as const) {
    const error = toCliError(
      new PlatformApiError("Nope.", code, {
        status,
        requestId: "req_0123456789abcdef",
      }),
    );
    assert.equal(error.message, "Nope.", `${status} ${code}`);
  }
  const withoutId = toCliError(
    new PlatformApiError("Something broke.", "INTERNAL_ERROR", {
      status: 500,
    }),
  );
  assert.equal(withoutId.message, "Something broke.");
});

test("no report hint on the command that files reports", () => {
  const error = toCliError(
    new PlatformApiError("Something broke.", "INTERNAL_ERROR", {
      status: 500,
      requestId: "req_0123456789abcdef",
    }),
    { command: "cloud feedback" },
  );
  assert.equal(error.message, "Something broke.");
});

test("resolveEvalLaunchCiMetadata sends commitSha and branch in a git folder, nothing outside git, and lets CI env win", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mcpjam-eval-git-"));
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();

  const captureCiHeader = async (
    ci: Awaited<ReturnType<typeof resolveEvalLaunchCiMetadata>>,
    env: NodeJS.ProcessEnv = {},
  ): Promise<string | null> => {
    let seenHeader: string | null = null;
    const fetchFn: typeof fetch = async (_input, init) => {
      seenHeader = new Headers(init?.headers).get(RUN_LAUNCH_HEADERS.ci);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const { client } = buildPlatformClient(
      { apiKey: "sk_test", ci },
      { env, authFilePath: await tempAuthFile(), fetchFn, now: () => NOW },
    );
    await client.createEvalRun({ projectId: "proj_1", body: {} });
    return seenHeader;
  };

  try {
    // Outside a git repository: nothing is sent.
    const outsideCi = await resolveEvalLaunchCiMetadata({ cwd: dir, env: {} });
    assert.equal(outsideCi, undefined);
    assert.equal(await captureCiHeader(outsideCi), null);

    // Inside a git repository (even with uncommitted changes): commitSha and
    // branch are sent, and dirty is omitted.
    git("init", "-b", "feat/laptop-eval");
    git("config", "user.email", "tests@example.test");
    git("config", "user.name", "Tests");
    await writeFile(path.join(dir, "a.txt"), "one");
    git("add", "a.txt");
    git("commit", "-m", "initial");
    const headSha = git("rev-parse", "HEAD");
    await writeFile(path.join(dir, "a.txt"), "dirty");

    const localCi = await resolveEvalLaunchCiMetadata({ cwd: dir, env: {} });
    assert.deepEqual(localCi, {
      branch: "feat/laptop-eval",
      commitSha: headSha,
    });
    const localHeader = await captureCiHeader(localCi);
    assert.deepEqual(JSON.parse(localHeader!), {
      branch: "feat/laptop-eval",
      commitSha: headSha,
    });

    // CI env wins over local git metadata on overlapping fields.
    const ciSha = "a".repeat(40);
    const ciEnv: NodeJS.ProcessEnv = {
      GITHUB_ACTIONS: "true",
      GITHUB_SHA: ciSha,
      GITHUB_REF_NAME: "ci-branch",
      GITHUB_REPOSITORY: "acme/server",
      GITHUB_RUN_ID: "42",
    };
    const mergedCi = await resolveEvalLaunchCiMetadata({
      cwd: dir,
      env: ciEnv,
    });
    assert.equal(mergedCi?.commitSha, ciSha);
    assert.equal(mergedCi?.branch, "ci-branch");
    assert.equal(mergedCi?.provider, "github_actions");

    // Autodetect opt-out env vars are honored.
    assert.equal(
      await resolveEvalLaunchCiMetadata({
        cwd: dir,
        env: { MCPJAM_GIT_AUTODETECT: "0" },
      }),
      undefined,
    );
    assert.equal(
      await resolveEvalLaunchCiMetadata({
        cwd: dir,
        env: { MCPJAM_GIT_AUTODETECT: "false" },
      }),
      undefined,
    );
    assert.equal(
      await resolveEvalLaunchCiMetadata({
        cwd: dir,
        env: { ...ciEnv, MCPJAM_CI_AUTODETECT: "0" },
      }),
      undefined,
    );
    assert.equal(
      await resolveEvalLaunchCiMetadata({
        cwd: dir,
        env: { ...ciEnv, MCPJAM_CI_AUTODETECT: "false" },
      }),
      undefined,
    );
    // MCPJAM_GIT_AUTODETECT=0 still preserves CI env metadata when in CI.
    const ciOnly = await resolveEvalLaunchCiMetadata({
      cwd: dir,
      env: { ...ciEnv, MCPJAM_GIT_AUTODETECT: "0" },
    });
    assert.equal(ciOnly?.commitSha, ciSha);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
