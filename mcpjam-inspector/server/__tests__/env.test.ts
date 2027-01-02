import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getConfiguredConvexOrigins,
  getInspectorClientRuntimeConfig,
  getInspectorClientRuntimeConfigScript,
  getInspectorEnvFileNames,
  loadInspectorEnv,
} from "../env.js";

const ORIGINAL_CONVEX_HTTP_URL = process.env.CONVEX_HTTP_URL;
const ORIGINAL_PRIORITY_TEST = process.env.MCPJAM_ENV_PRIORITY_TEST;

// Every input `getInspectorClientRuntimeConfig` reads, cleared per-test. The
// assertions below pin an exact serialization, so a developer shell (or a
// repo `.env`) that exports VITE_CONVEX_URL or WORKOS_CLIENT_ID would
// otherwise fail the suite on one machine and pass on another.
const RUNTIME_CONFIG_ENV_KEYS = [
  "CONVEX_HTTP_URL",
  "VITE_CONVEX_URL",
  "WORKOS_CLIENT_ID",
  "VITE_WORKOS_CLIENT_ID",
  "WORKOS_API_HOSTNAME",
  "VITE_WORKOS_API_HOSTNAME",
  "DO_NOT_TRACK",
  "MCPJAM_TELEMETRY_DISABLED",
  "MCPJAM_SANDBOX_ORIGIN",
  "MCPJAM_PLATFORM_AGENT",
  "MCPJAM_HOSTED_ORIGIN",
  "MCPJAM_PUBLIC_ORIGIN",
  "MCPJAM_INSPECTOR_PUBLIC_URL",
  "BASE_URL",
] as const;
const ORIGINAL_RUNTIME_CONFIG_ENV = Object.fromEntries(
  RUNTIME_CONFIG_ENV_KEYS.map((key) => [key, process.env[key]]),
);

beforeEach(() => {
  for (const key of RUNTIME_CONFIG_ENV_KEYS) {
    delete process.env[key];
  }
});

afterEach(() => {
  for (const key of RUNTIME_CONFIG_ENV_KEYS) {
    const original = ORIGINAL_RUNTIME_CONFIG_ENV[key];
    if (original === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = original;
    }
  }

  if (ORIGINAL_CONVEX_HTTP_URL === undefined) {
    delete process.env.CONVEX_HTTP_URL;
  } else {
    process.env.CONVEX_HTTP_URL = ORIGINAL_CONVEX_HTTP_URL;
  }

  if (ORIGINAL_PRIORITY_TEST === undefined) {
    delete process.env.MCPJAM_ENV_PRIORITY_TEST;
  } else {
    process.env.MCPJAM_ENV_PRIORITY_TEST = ORIGINAL_PRIORITY_TEST;
  }
});

describe("env loader", () => {
  it("uses Vite-compatible file precedence in development", () => {
    expect(getInspectorEnvFileNames("development")).toEqual([
      ".env.development.local",
      ".env.development",
      ".env.local",
      ".env",
    ]);
  });

  it("prefers .env.development values ahead of .env.local", () => {
    delete process.env.CONVEX_HTTP_URL;
    delete process.env.MCPJAM_ENV_PRIORITY_TEST;

    const tempRoot = mkdtempSync(join(tmpdir(), "mcpjam-env-"));
    const resolvedTempRoot = realpathSync(tempRoot);
    const originalCwd = process.cwd();
    const serverDir = join(tempRoot, "server", "dist");
    mkdirSync(serverDir, { recursive: true });

    writeFileSync(
      join(tempRoot, ".env.local"),
      [
        "CONVEX_HTTP_URL=https://local-priority.convex.site",
        "MCPJAM_ENV_PRIORITY_TEST=local",
      ].join("\n"),
    );
    writeFileSync(
      join(tempRoot, ".env.development"),
      [
        "CONVEX_HTTP_URL=https://development-fallback.convex.site",
        "MCPJAM_ENV_PRIORITY_TEST=development",
      ].join("\n"),
    );

    try {
      process.chdir(tempRoot);
      const loadedEnv = loadInspectorEnv(serverDir);

      expect(process.env.CONVEX_HTTP_URL).toBe(
        "https://development-fallback.convex.site",
      );
      expect(process.env.MCPJAM_ENV_PRIORITY_TEST).toBe("development");
      expect(loadedEnv.loadedFiles).toEqual([
        join(resolvedTempRoot, ".env.development"),
        join(resolvedTempRoot, ".env.local"),
      ]);
    } finally {
      process.chdir(originalCwd);
      rmSync(tempRoot, { force: true, recursive: true });
    }
  });

  it("reads NO file under a launcher-resolved runtime, even for values the profile left out", () => {
    const tempRoot = mkdtempSync(join(tmpdir(), "mcpjam-env-resolved-"));
    const originalCwd = process.cwd();
    const serverDir = join(tempRoot, "server", "dist");
    mkdirSync(serverDir, { recursive: true });
    writeFileSync(
      join(tempRoot, ".env.local"),
      [
        "CONVEX_HTTP_URL=https://other-target.convex.site",
        "MCPJAM_ENV_PRIORITY_TEST=from-another-file",
      ].join("\n"),
    );
    const originalMarker = process.env.MCPJAM_RESOLVED_RUNTIME;
    process.env.MCPJAM_RESOLVED_RUNTIME = "1";
    process.env.CONVEX_HTTP_URL = "https://selected-profile.convex.site";
    delete process.env.MCPJAM_ENV_PRIORITY_TEST;
    try {
      process.chdir(tempRoot);
      const loadedEnv = loadInspectorEnv(serverDir);
      expect(loadedEnv.loadedFiles).toEqual([]);
      expect(process.env.CONVEX_HTTP_URL).toBe(
        "https://selected-profile.convex.site",
      );
      expect(process.env.MCPJAM_ENV_PRIORITY_TEST).toBeUndefined();

      delete process.env.CONVEX_HTTP_URL;
      expect(() => loadInspectorEnv(serverDir)).toThrow(
        /launcher-resolved configuration does not set it/,
      );
      expect(process.env.CONVEX_HTTP_URL).toBeUndefined();
    } finally {
      process.chdir(originalCwd);
      if (originalMarker === undefined) {
        delete process.env.MCPJAM_RESOLVED_RUNTIME;
      } else {
        process.env.MCPJAM_RESOLVED_RUNTIME = originalMarker;
      }
      rmSync(tempRoot, { force: true, recursive: true });
    }
  });

  it("derives hosted client runtime config from CONVEX_HTTP_URL", () => {
    process.env.CONVEX_HTTP_URL = "https://demo-deployment.convex.site";

    expect(getInspectorClientRuntimeConfig()).toEqual({
      convexUrl: "https://demo-deployment.convex.cloud",
      convexSiteUrl: "https://demo-deployment.convex.site",
    });
  });

  it("passes custom Convex domains through unchanged", () => {
    // Production fronts the deployment on first-party hostnames, so there is no
    // `.convex.cloud` ↔ `.convex.site` suffix to swap: both values must come
    // straight from the environment.
    process.env.VITE_CONVEX_URL = "https://rt.mcpjam.com";
    process.env.CONVEX_HTTP_URL = "https://rt-http.mcpjam.com";

    expect(getInspectorClientRuntimeConfig()).toEqual({
      convexUrl: "https://rt.mcpjam.com",
      convexSiteUrl: "https://rt-http.mcpjam.com",
    });
  });

  it("serializes hosted client runtime config for html injection", () => {
    process.env.CONVEX_HTTP_URL = "https://demo-deployment.convex.site";

    expect(getInspectorClientRuntimeConfigScript()).toBe(
      '<script>window.__MCP_RUNTIME_CONFIG__={"convexUrl":"https://demo-deployment.convex.cloud","convexSiteUrl":"https://demo-deployment.convex.site"};</script>',
    );
  });

  it("serves WorkOS client config from the environment, unprefixed name winning", () => {
    process.env.WORKOS_CLIENT_ID = "client_runtime";
    process.env.VITE_WORKOS_CLIENT_ID = "client_build";
    process.env.WORKOS_API_HOSTNAME = "auth.example.com";

    const config = getInspectorClientRuntimeConfig();
    expect(config.workosClientId).toBe("client_runtime");
    expect(config.workosApiHostname).toBe("auth.example.com");
  });

  it("falls back to the VITE_-prefixed WorkOS names during migration", () => {
    process.env.VITE_WORKOS_CLIENT_ID = "client_build";
    process.env.VITE_WORKOS_API_HOSTNAME = "auth.build.example.com";

    const config = getInspectorClientRuntimeConfig();
    expect(config.workosClientId).toBe("client_build");
    expect(config.workosApiHostname).toBe("auth.build.example.com");
  });

  // The guard used to key off the two Convex fields only, so an environment
  // that set WorkOS config but no Convex URL would inject no script at all and
  // the client would silently fall back to its build-time values.
  it("injects the script when only WorkOS config is present", () => {
    process.env.WORKOS_CLIENT_ID = "client_runtime";

    expect(getInspectorClientRuntimeConfigScript()).toBe(
      '<script>window.__MCP_RUNTIME_CONFIG__={"workosClientId":"client_runtime"};</script>',
    );
  });

  it("emits no script when nothing is configured", () => {
    expect(getInspectorClientRuntimeConfigScript()).toBeNull();
  });

  it.each(["1", "true"])(
    "tells the browser about DO_NOT_TRACK=%s, which alone is enough to inject the script",
    (value) => {
      process.env.DO_NOT_TRACK = value;

      expect(getInspectorClientRuntimeConfig()).toMatchObject({
        doNotTrack: true,
      });
      expect(getInspectorClientRuntimeConfigScript()).toBe(
        '<script>window.__MCP_RUNTIME_CONFIG__={"doNotTrack":true};</script>',
      );
    },
  );

  it("serves MCPJAM_SANDBOX_ORIGIN as an origin the browser prefers to its build-time one", () => {
    process.env.MCPJAM_SANDBOX_ORIGIN = " https://sandbox.customer.example/ignored/path ";

    expect(getInspectorClientRuntimeConfig().sandboxOrigin).toBe(
      "https://sandbox.customer.example",
    );
    expect(getInspectorClientRuntimeConfigScript()).toBe(
      '<script>window.__MCP_RUNTIME_CONFIG__={"sandboxOrigin":"https://sandbox.customer.example"};</script>',
    );
  });

  it("prints an invalid MCPJAM_SANDBOX_ORIGIN warning on stderr once in production without VERBOSE_LOGS", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERBOSE_LOGS", "");
    const { logger } = await import("../utils/logger.js");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    try {
      process.env.MCPJAM_SANDBOX_ORIGIN = "sandbox.customer.example";

      expect(getInspectorClientRuntimeConfig().sandboxOrigin).toBeUndefined();
      expect(getInspectorClientRuntimeConfig().sandboxOrigin).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(stderr).toHaveBeenCalledTimes(1);
      expect(stderr).toHaveBeenCalledWith(`${warn.mock.calls[0][0]}\n`);
    } finally {
      stderr.mockRestore();
      warn.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it.each(["javascript:alert(1)", "ftp://sandbox.customer.example", "sandbox"])(
    "serves no sandbox origin for %s, and says so once",
    async (value) => {
      const { logger } = await import("../utils/logger.js");
      const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
      process.env.MCPJAM_SANDBOX_ORIGIN = value;

      expect(getInspectorClientRuntimeConfig().sandboxOrigin).toBeUndefined();
      expect(getInspectorClientRuntimeConfig().sandboxOrigin).toBeUndefined();
      expect(getInspectorClientRuntimeConfigScript()).toBeNull();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain("MCPJAM_SANDBOX_ORIGIN");
      warn.mockRestore();
    },
  );

  it("tells the browser to hide the agent under MCPJAM_PLATFORM_AGENT=off, and only then", () => {
    process.env.MCPJAM_PLATFORM_AGENT = "off";
    expect(getInspectorClientRuntimeConfigScript()).toBe(
      '<script>window.__MCP_RUNTIME_CONFIG__={"platformAgentDisabled":true};</script>',
    );

    for (const value of ["on", "OFF", "false", "0", ""]) {
      process.env.MCPJAM_PLATFORM_AGENT = value;
      expect(getInspectorClientRuntimeConfig()).not.toHaveProperty(
        "platformAgentDisabled",
      );
    }
  });

  it("says nothing about tracking for any other DO_NOT_TRACK value", () => {
    process.env.DO_NOT_TRACK = "0";

    expect(getInspectorClientRuntimeConfig()).not.toHaveProperty("doNotTrack");
    expect(getInspectorClientRuntimeConfigScript()).toBeNull();
  });

  it("exposes publicOrigin from MCPJAM_HOSTED_ORIGIN, MCPJAM_PUBLIC_ORIGIN, or MCPJAM_INSPECTOR_PUBLIC_URL and ignores BASE_URL", () => {
    expect(getInspectorClientRuntimeConfig()).not.toHaveProperty(
      "publicOrigin",
    );

    process.env.BASE_URL = "http://127.0.0.1:6274";
    expect(getInspectorClientRuntimeConfig()).not.toHaveProperty(
      "publicOrigin",
    );

    process.env.MCPJAM_INSPECTOR_PUBLIC_URL =
      "https://inspector.example.com/path";
    expect(getInspectorClientRuntimeConfig().publicOrigin).toBe(
      "https://inspector.example.com",
    );

    process.env.MCPJAM_PUBLIC_ORIGIN = "https://public.example.com/";
    expect(getInspectorClientRuntimeConfig().publicOrigin).toBe(
      "https://public.example.com",
    );

    process.env.MCPJAM_HOSTED_ORIGIN = "https://gcp.mcpjam.com/";
    expect(getInspectorClientRuntimeConfig().publicOrigin).toBe(
      "https://gcp.mcpjam.com",
    );
    expect(getInspectorClientRuntimeConfigScript()).toBe(
      '<script>window.__MCP_RUNTIME_CONFIG__={"publicOrigin":"https://gcp.mcpjam.com"};</script>',
    );

    process.env.MCPJAM_HOSTED_ORIGIN = "http://internal.example.com:6274/foo";
    expect(getInspectorClientRuntimeConfig().publicOrigin).toBe(
      "http://internal.example.com:6274",
    );
  });

  it.each(["javascript:alert(1)", "ftp://gcp.mcpjam.com", "not-a-url"])(
    "ignores non-http(s) publicOrigin value %s",
    (value) => {
      process.env.MCPJAM_HOSTED_ORIGIN = value;
      expect(getInspectorClientRuntimeConfig()).not.toHaveProperty(
        "publicOrigin",
      );
      expect(getInspectorClientRuntimeConfigScript()).toBeNull();
    },
  );

  it("falls back to the next valid public origin when a higher-precedence one is invalid", () => {
    process.env.MCPJAM_HOSTED_ORIGIN = "mcpjam.corp.com";
    process.env.MCPJAM_PUBLIC_ORIGIN = "not-a-url";
    process.env.MCPJAM_INSPECTOR_PUBLIC_URL =
      "https://inspector.example.com/path";
    expect(getInspectorClientRuntimeConfig().publicOrigin).toBe(
      "https://inspector.example.com",
    );
  });
});

describe("getConfiguredConvexOrigins", () => {
  const ORIGINAL_CONVEX_URL = process.env.CONVEX_URL;
  beforeEach(() => {
    delete process.env.CONVEX_URL;
  });
  afterEach(() => {
    if (ORIGINAL_CONVEX_URL === undefined) delete process.env.CONVEX_URL;
    else process.env.CONVEX_URL = ORIGINAL_CONVEX_URL;
  });

  it("uses custom domains exactly as configured", () => {
    process.env.CONVEX_URL = "https://rt.example.com/";
    process.env.VITE_CONVEX_URL = "https://rt.example.com";
    process.env.CONVEX_HTTP_URL = "https://rt-http.example.com";

    expect(getConfiguredConvexOrigins()).toEqual({
      api: ["https://rt.example.com"],
      http: ["https://rt-http.example.com"],
    });
  });

  it("derives the other half of a default-host deployment", () => {
    process.env.CONVEX_HTTP_URL = "https://happy-otter-123.convex.site";

    expect(getConfiguredConvexOrigins()).toEqual({
      api: ["https://happy-otter-123.convex.cloud"],
      http: ["https://happy-otter-123.convex.site"],
    });
  });

  it("is empty when no backend is configured", () => {
    expect(getConfiguredConvexOrigins()).toEqual({ api: [], http: [] });
  });
});
