import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  readFileSync,
  statSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Command } from "commander";
import { getAuthFilePath } from "../src/lib/auth-store.js";
import { platformOptionsFromArgv } from "../src/lib/platform-command.js";
import {
  featureCachePath,
  readCachedFeatureContext,
  readCachedFeatures,
  syncFeatureCacheAfter,
} from "../src/lib/feature-cache.js";

const API_URL = "https://app.example.test/api/v1";

async function isolatedEnv(): Promise<NodeJS.ProcessEnv> {
  const dir = await mkdtemp(path.join(tmpdir(), "mcpjam-features-"));
  return { XDG_CONFIG_HOME: dir, APPDATA: dir };
}

function writeCache(env: NodeJS.ProcessEnv, contents: unknown): void {
  const file = featureCachePath(env);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(contents));
}

/** A saved login for `API_URL`, the credential the cache follows. */
function writeLogin(env: NodeJS.ProcessEnv): void {
  const file = getAuthFilePath({ env });
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      issuer: "https://login.example.test",
      clientId: "client_123",
      tokenEndpoint: "https://login.example.test/oauth2/token",
      apiUrl: API_URL,
      accessToken: "access-token",
      refreshToken: "refresh-token",
      expiresAt: 1893456000000,
    }),
  );
}

/** `mcpjam cloud <name>`, with the options the real tree carries. */
function cloudCommand(name: string, apiKey?: string): Command {
  const program = new Command().name("mcpjam");
  const cloud = program.command("cloud").option("--api-key <key>");
  if (apiKey) cloud.setOptionValue("apiKey", apiKey);
  return name
    .split(" ")
    .reduce((parent, command) => parent.command(command), cloud);
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function stubReport(
  enabled: string[],
): { requested: string[]; signals: AbortSignal[] } {
  const requested: string[] = [];
  const signals: AbortSignal[] = [];
  globalThis.fetch = (async (target: unknown, init?: RequestInit) => {
    const pathname = new URL(String(target)).pathname;
    requested.push(pathname);
    const signal =
      init?.signal ??
      (target instanceof Request ? target.signal : undefined);
    if (signal) signals.push(signal);
    if (pathname.endsWith("/projects")) {
      return Response.json({
        items: [
          {
            id: "project-1",
            name: "Project",
            description: null,
            icon: null,
            organizationId: "org-1",
            visibility: null,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      });
    }
    return Response.json({
      enabled,
      organizations: [{ organizationId: "org-1", enabled }],
    });
  }) as typeof fetch;
  return { requested, signals };
}

describe("the features cache", () => {
  test("reads nothing on without a cache", async () => {
    assert.deepEqual(readCachedFeatures(await isolatedEnv()), {});
  });

  test("fails closed on first API-key help without a cache", async () => {
    const env = await isolatedEnv();
    env.MCPJAM_API_KEY = "sk_test_first_help";
    env.MCPJAM_API_URL = API_URL;
    assert.deepEqual(readCachedFeatureContext(env), {
      features: {},
      organizations: [],
      projects: [],
    });
  });

  test("reads the cached features this CLI knows", async () => {
    const env = await isolatedEnv();
    writeLogin(env);
    writeCache(env, {
      apiUrl: API_URL,
      savedAt: 1,
      enabled: ["mock-servers", "a-newer-beta"],
    });
    assert.deepEqual(readCachedFeatures(env), { "mock-servers": true });
  });

  test("is written after a cloud command, and not again within the hour", async () => {
    const env = await isolatedEnv();
    writeLogin(env);
    const { requested } = stubReport(["mock-servers"]);
    assert.equal(
      await syncFeatureCacheAfter(cloudCommand("whoami"), {
        env,
        now: () => 1_000,
      }),
      "written",
    );
    assert.deepEqual(requested, ["/api/v1/me/features"]);
    assert.deepEqual(readCachedFeatures(env), { "mock-servers": true });
    if (process.platform !== "win32") {
      assert.equal(statSync(featureCachePath(env)).mode & 0o077, 0);
    }
    assert.deepEqual(readCachedFeatureContext(env), {
      features: { "mock-servers": true },
      organizations: [{ organizationId: "org-1", enabled: ["mock-servers"] }],
      projects: [],
    });

    assert.equal(
      await syncFeatureCacheAfter(cloudCommand("whoami"), {
        env,
        now: () => 2_000,
      }),
      "fresh",
    );
    assert.equal(requested.length, 1);

    // A login always rewrites it: the account may have changed.
    assert.equal(
      await syncFeatureCacheAfter(cloudCommand("login"), {
        env,
        now: () => 3_000,
      }),
      "written",
    );
    assert.equal(requested.length, 2);
  });

  test("skips refresh after offline Cloud status and eval validation", async () => {
    const env = await isolatedEnv();
    env.MCPJAM_API_KEY = "sk_test_offline_cloud";
    env.MCPJAM_API_URL = API_URL;
    const { requested } = stubReport([]);

    assert.equal(
      await syncFeatureCacheAfter(
        cloudCommand("status", env.MCPJAM_API_KEY),
        { env },
      ),
      "skipped",
    );
    assert.equal(
      await syncFeatureCacheAfter(
        cloudCommand("eval validate", env.MCPJAM_API_KEY),
        { env },
      ),
      "skipped",
    );
    assert.deepEqual(requested, []);

    const liveValidation = cloudCommand(
      "eval validate",
      env.MCPJAM_API_KEY,
    ).option("--project <id>");
    liveValidation.setOptionValue("project", "project-1");
    assert.equal(
      await syncFeatureCacheAfter(liveValidation, { env }),
      "written",
    );
    assert.deepEqual(requested, ["/api/v1/me/features"]);
  });

  test("refreshes a union-only cache with organization and project scope", async () => {
    const env = await isolatedEnv();
    writeLogin(env);
    writeCache(env, {
      apiUrl: API_URL,
      savedAt: 1_000,
      enabled: ["environments"],
    });
    const { requested } = stubReport(["environments"]);

    assert.equal(
      await syncFeatureCacheAfter(cloudCommand("whoami"), {
        env,
        now: () => 2_000,
      }),
      "written",
    );
    assert.equal(requested.length, 2);
    assert.deepEqual(readCachedFeatureContext(env).organizations, [
      { organizationId: "org-1", enabled: ["environments"] },
    ]);
  });

  test("refreshes API-key cache by credential identity without storing the key", async () => {
    const env = await isolatedEnv();
    env.MCPJAM_API_URL = API_URL;
    const firstKey = "sk_test_cache_identity_one";
    const secondKey = "sk_test_cache_identity_two";
    env.MCPJAM_API_KEY = firstKey;
    const { requested, signals } = stubReport(["environments"]);
    assert.equal(
      await syncFeatureCacheAfter(cloudCommand("whoami"), {
        env,
        now: () => 1_000,
      }),
      "written",
    );
    assert.deepEqual(requested, ["/api/v1/me/features", "/api/v1/projects"]);
    assert.notStrictEqual(signals[0], signals[1]);
    assert.deepEqual(readCachedFeatureContext(env).features, {
      environments: true,
    });
    const firstCache = readFileSync(featureCachePath(env), "utf8");
    assert.ok(!firstCache.includes(firstKey));
    assert.match(JSON.parse(firstCache).apiKeyHash, /^[0-9a-f]{64}$/);

    env.MCPJAM_API_KEY = secondKey;
    assert.deepEqual(readCachedFeatureContext(env).features, {});
    assert.equal(
      await syncFeatureCacheAfter(cloudCommand("whoami"), {
        env,
        now: () => 2_000,
      }),
      "written",
    );
    assert.deepEqual(requested, [
      "/api/v1/me/features",
      "/api/v1/projects",
      "/api/v1/me/features",
      "/api/v1/projects",
    ]);
    assert.notStrictEqual(signals[2], signals[3]);
    assert.deepEqual(readCachedFeatureContext(env).features, {
      environments: true,
    });
    assert.ok(
      !readFileSync(featureCachePath(env), "utf8").includes(secondKey),
    );

    env.MCPJAM_API_KEY = firstKey;
    assert.deepEqual(readCachedFeatureContext(env).features, {});
  });

  test("reads API-key cache options from cloud help argv", () => {
    const apiKey = "sk_test_cli_help_identity";
    assert.deepEqual(
      platformOptionsFromArgv([
        "node",
        "mcpjam",
        "cloud",
        "projects",
        "list",
        "--api-key",
        apiKey,
        `--api-url=${API_URL}`,
        "--help",
      ]),
      { apiKey, apiUrl: API_URL },
    );
  });

  test("keeps the cache when the report can't be read", async () => {
    const env = await isolatedEnv();
    writeLogin(env);
    writeCache(env, { apiUrl: API_URL, savedAt: 0, enabled: ["skills"] });
    globalThis.fetch = (async () =>
      new Response("not found", { status: 404 })) as typeof fetch;
    assert.equal(
      await syncFeatureCacheAfter(cloudCommand("whoami"), {
        env,
        now: () => 10 * 60 * 60 * 1000,
      }),
      "unavailable",
    );
    assert.deepEqual(readCachedFeatures(env), { skills: true });
  });

  test("is removed on logout, and ignored outside cloud commands", async () => {
    const env = await isolatedEnv();
    writeCache(env, { apiUrl: API_URL, savedAt: 1, enabled: ["skills"] });
    const { requested } = stubReport([]);
    assert.equal(
      await syncFeatureCacheAfter(
        new Command().name("mcpjam").command("server"),
        {
          env,
        },
      ),
      "skipped",
    );
    assert.equal(requested.length, 0);
    assert.ok(existsSync(featureCachePath(env)));

    assert.equal(
      await syncFeatureCacheAfter(cloudCommand("logout"), { env }),
      "removed",
    );
    assert.equal(existsSync(featureCachePath(env)), false);
  });
});
