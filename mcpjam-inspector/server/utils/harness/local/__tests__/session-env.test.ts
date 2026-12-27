import { describe, expect, it } from "vitest";
import {
  LOCAL_HARNESS_ENV_ALLOWLIST,
  LocalHarnessEnvError,
  buildLocalHarnessEnv,
  syntheticHomeDirectories,
} from "../session-env.js";

const HOME = "/state/sessions/s1/home";
const ROOT = "/home/dev/project";

/** A parent environment shaped like a real Inspector process: locale and
 *  terminal alongside every credential a server holds. */
const PARENT: NodeJS.ProcessEnv = {
  LANG: "en_US.UTF-8",
  TERM: "xterm-256color",
  PATH: "/home/dev/.nvm/versions/node/v22/bin:/home/dev/project/node_modules/.bin:/usr/bin",
  HOME: "/home/dev",
  ANTHROPIC_API_KEY: "sk-ant-canary",
  AI_GATEWAY_API_KEY: "gw-canary",
  INSPECTOR_SERVICE_TOKEN: "svc-canary",
  E2B_API_KEY: "e2b-canary",
  AWS_SECRET_ACCESS_KEY: "aws-canary",
  DATABASE_URL: "postgres://canary",
  GITHUB_TOKEN: "gh-canary",
  NPM_TOKEN: "npm-canary",
  SSH_AUTH_SOCK: "/tmp/ssh-canary",
};

describe("the child environment is an allowlist", () => {
  const env = buildLocalHarnessEnv({
    syntheticHome: HOME,
    sessionRoot: ROOT,
    platform: "linux",
    base: PARENT,
  });

  it("carries no credential from the parent", () => {
    const serialized = JSON.stringify(env);
    for (const canary of [
      "sk-ant-canary",
      "gw-canary",
      "svc-canary",
      "e2b-canary",
      "aws-canary",
      "postgres://canary",
      "gh-canary",
      "npm-canary",
      "/tmp/ssh-canary",
    ]) {
      expect(serialized).not.toContain(canary);
    }
  });

  it("points HOME at the synthetic root, never the user's real home", () => {
    expect(env.HOME).toBe(HOME);
    expect(env.HOME).not.toBe(PARENT.HOME);
  });

  it("builds PATH instead of inheriting the user's", () => {
    // Inheriting would hand the child every version-manager shim and
    // project-local `node_modules/.bin` on the user's PATH.
    expect(env.PATH).toBe("/usr/bin:/bin:/usr/sbin:/sbin");
    expect(env.PATH).not.toContain("node_modules");
    expect(env.PATH).not.toContain(".nvm");
  });

  it("redirects every conventional config and cache path into the session", () => {
    expect(env.XDG_CONFIG_HOME).toBe(`${HOME}/.config`);
    expect(env.XDG_CACHE_HOME).toBe(`${HOME}/.cache`);
    expect(env.XDG_DATA_HOME).toBe(`${HOME}/.local/share`);
    expect(env.XDG_STATE_HOME).toBe(`${HOME}/.local/state`);
    expect(env.TMPDIR).toBe(`${HOME}/tmp`);
  });

  it("keeps the locale and terminal shape a vendor CLI needs", () => {
    expect(env.LANG).toBe("en_US.UTF-8");
    expect(env.TERM).toBe("xterm-256color");
  });

  it("tells the CLI it has no interactive terminal", () => {
    expect(env.CI).toBe("1");
    expect(env.NO_COLOR).toBe("1");
  });

  it("exposes an exactly-known key set", () => {
    expect(Object.keys(env).sort()).toEqual(
      [
        "CI",
        "CLAUDE_CODE_TMPDIR",
        "HOME",
        "LANG",
        "NO_COLOR",
        "PATH",
        "PWD",
      "MCPJAM_LOCAL_CONTROL_ROOT",
      "MCPJAM_LOCAL_DENIED_ROOTS",
        "TERM",
        "TMPDIR",
        "XDG_CACHE_HOME",
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
        "XDG_STATE_HOME",
      ].sort(),
    );
  });

  it("locks the allowlist so an addition is a reviewed edit", () => {
    expect(LOCAL_HARNESS_ENV_ALLOWLIST).not.toContain("PATH");
    expect(LOCAL_HARNESS_ENV_ALLOWLIST).not.toContain("HOME");
    expect(LOCAL_HARNESS_ENV_ALLOWLIST).toEqual([
      "LANG",
      "LC_ALL",
      "LC_CTYPE",
      "TERM",
      "TZ",
      "COLORTERM",
      "SYSTEMROOT",
      "SYSTEMDRIVE",
      "WINDIR",
      "COMSPEC",
      "PATHEXT",
      "NUMBER_OF_PROCESSORS",
      "PROCESSOR_ARCHITECTURE",
    ]);
  });
});

describe("the runtime the session is launched from", () => {
  const LAYER = "/home/dev/.mcpjam/harness-local/runtime/inspector-layer/abc";
  const PACK = "/home/dev/.mcpjam/harness-local/runtime/linux-x64/1.0.0/codex";

  it("is named in the agent's own deny rules, alongside sibling sessions", () => {
    const env = buildLocalHarnessEnv({
      syntheticHome: HOME,
      sessionRoot: ROOT,
      base: PARENT,
      platform: "linux",
      extraDeniedRoots: [LAYER, PACK, LAYER],
    });
    const denied = JSON.parse(env.MCPJAM_LOCAL_DENIED_ROOTS!) as string[];
    expect(denied).toContain(LAYER);
    expect(denied).toContain(PACK);
    expect(denied.filter((root) => root === LAYER)).toHaveLength(1);
  });

  it("refuses a relative runtime root rather than denying a path relative to who knows what", () => {
    expect(() =>
      buildLocalHarnessEnv({
        syntheticHome: HOME,
        sessionRoot: ROOT,
        base: PARENT,
        platform: "linux",
        extraDeniedRoots: ["inspector-layer/abc"],
      }),
    ).toThrow(/absolute path/);
  });
});

describe("scoped values", () => {
  it("adds the session's gateway endpoint and capability", () => {
    const env = buildLocalHarnessEnv({
      syntheticHome: HOME,
      sessionRoot: ROOT,
      platform: "linux",
      base: PARENT,
      scoped: {
        ANTHROPIC_BASE_URL: "http://127.0.0.1:39271/gateway",
        ANTHROPIC_AUTH_TOKEN: "session-capability",
      },
    });
    expect(env.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:39271/gateway");
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe("session-capability");
  });

  it.each([
    "PATH",
    "HOME",
    "NODE_OPTIONS",
    "LD_PRELOAD",
    "DYLD_INSERT_LIBRARIES",
    // Scoped values are applied last, so without these a caller could point
    // the child's config, cache, and temp roots back at the real home and undo
    // the synthetic home entirely.
    "XDG_CONFIG_HOME",
    "XDG_CACHE_HOME",
    "TMPDIR",
    // The vendor CLI extracts its native binary here, so a scoped override
    // would put that extraction back outside the session's disposable state.
    "CLAUDE_CODE_TMPDIR",
    "APPDATA",
  ])("refuses to let a caller inject %s", (name) => {
    expect(() =>
      buildLocalHarnessEnv({
        syntheticHome: HOME,
        sessionRoot: ROOT,
        platform: "linux",
        base: PARENT,
        scoped: { [name]: "/evil" },
      }),
    ).toThrow(LocalHarnessEnvError);
  });

  it("refuses a control character in a scoped value", () => {
    expect(() =>
      buildLocalHarnessEnv({
        syntheticHome: HOME,
        sessionRoot: ROOT,
        base: PARENT,
        scoped: { TOKEN: "a\nB=c" },
      }),
    ).toThrow(/control character/);
  });

  it("refuses a scoped name that is not an environment variable name", () => {
    expect(() =>
      buildLocalHarnessEnv({
        syntheticHome: HOME,
        sessionRoot: ROOT,
        base: PARENT,
        scoped: { "A-B": "x" },
      }),
    ).toThrow(LocalHarnessEnvError);
  });
});

describe("the adapter's own per-spawn environment", () => {
  it("passes the direct host-tool relay setting only to Codex", async () => {
    const { filterBridgeSuppliedEnv } = await import("../session-env.js");
    const env = { MCPJAM_CODEX_DIRECT_HOST_TOOLS: "1" };
    expect(filterBridgeSuppliedEnv(env, "codex")).toEqual(env);
    expect(filterBridgeSuppliedEnv(env, "claude-code")).toEqual({});
  });

  it("forwards the bridge's control variables and the vendor auth names", async () => {
    const { filterBridgeSuppliedEnv } = await import("../session-env.js");
    expect(
      filterBridgeSuppliedEnv({
        BRIDGE_CHANNEL_TOKEN: "tok",
        BRIDGE_WS_PORT: "39271",
        ANTHROPIC_BASE_URL: "http://127.0.0.1:1/gw",
      }),
    ).toEqual({
      BRIDGE_CHANNEL_TOKEN: "tok",
      BRIDGE_WS_PORT: "39271",
      ANTHROPIC_BASE_URL: "http://127.0.0.1:1/gw",
    });
  });

  it("drops everything else the adapter offers", async () => {
    const { filterBridgeSuppliedEnv } = await import("../session-env.js");
    expect(
      filterBridgeSuppliedEnv({
        HOME: "/home/dev",
        PATH: "/evil",
        LD_PRELOAD: "/evil.so",
        SOMETHING_NEW: "x",
      }),
    ).toEqual({});
  });

  it("drops a value carrying a control character", async () => {
    const { filterBridgeSuppliedEnv } = await import("../session-env.js");
    expect(filterBridgeSuppliedEnv({ BRIDGE_CHANNEL_TOKEN: "a\nB=c" })).toEqual(
      {},
    );
  });

  it.each([
    ["undefined", undefined],
    ["a runtime null", null],
  ])("returns an empty map for %s", async (_label, value) => {
    const { filterBridgeSuppliedEnv } = await import("../session-env.js");
    expect(
      filterBridgeSuppliedEnv(value as unknown as Record<string, string>),
    ).toEqual({});
  });

  it("keeps an allowlisted empty value rather than inventing one", async () => {
    // An empty string is a value the adapter chose; dropping it would make the
    // child fall back to a default the adapter deliberately overrode.
    const { filterBridgeSuppliedEnv } = await import("../session-env.js");
    expect(filterBridgeSuppliedEnv({ BRIDGE_CHANNEL_TOKEN: "" })).toEqual({
      BRIDGE_CHANNEL_TOKEN: "",
    });
  });
});

describe("windows", () => {
  it("redirects the Windows profile paths too", () => {
    const env = buildLocalHarnessEnv({
      syntheticHome: "C:\\state\\home",
      sessionRoot: "C:\\project",
      platform: "win32",
      base: { SYSTEMROOT: "C:\\Windows" },
    });
    expect(env.USERPROFILE).toBe("C:\\state\\home");
    expect(env.PATH).toContain("C:\\Windows\\System32");
  });
});

describe("preconditions", () => {
  it("requires absolute paths", () => {
    expect(() =>
      buildLocalHarnessEnv({ syntheticHome: "home", sessionRoot: ROOT }),
    ).toThrow(/absolute/);
    expect(() =>
      buildLocalHarnessEnv({ syntheticHome: HOME, sessionRoot: "project" }),
    ).toThrow(/absolute/);
  });

  it("lists the directories the synthetic home needs up front", () => {
    expect(syntheticHomeDirectories(HOME, "linux")).toEqual([
      HOME,
      `${HOME}/tmp`,
      `${HOME}/.config`,
      `${HOME}/.cache`,
      `${HOME}/.local/share`,
      `${HOME}/.local/state`,
    ]);
  });
});

describe("the vendor CLI's shell on Windows", () => {
  const WIN_HOME = "C:\\state\\sessions\\s1\\home";
  const WIN_ROOT = "C:\\Users\\dev\\project";

  it("names Git Bash for the child only when the provider resolved one", () => {
    const without = buildLocalHarnessEnv({
      syntheticHome: WIN_HOME,
      sessionRoot: WIN_ROOT,
      platform: "win32",
      base: {},
    });
    expect(without.CLAUDE_CODE_GIT_BASH_PATH).toBeUndefined();

    const withBash = buildLocalHarnessEnv({
      syntheticHome: WIN_HOME,
      sessionRoot: WIN_ROOT,
      platform: "win32",
      base: {},
      gitBashPath: "C:\\Program Files\\Git\\bin\\bash.exe",
    });
    expect(withBash.CLAUDE_CODE_GIT_BASH_PATH).toBe(
      "C:\\Program Files\\Git\\bin\\bash.exe",
    );
  });

  it("ignores it off Windows, where the CLI has a real shell", () => {
    const env = buildLocalHarnessEnv({
      syntheticHome: HOME,
      sessionRoot: ROOT,
      platform: "linux",
      base: {},
      gitBashPath: "/usr/bin/bash",
    });
    expect(env.CLAUDE_CODE_GIT_BASH_PATH).toBeUndefined();
  });

  it("refuses a relative shell path", () => {
    expect(() =>
      buildLocalHarnessEnv({
        syntheticHome: WIN_HOME,
        sessionRoot: WIN_ROOT,
        platform: "win32",
        base: {},
        gitBashPath: "Git\\bin\\bash.exe",
      }),
    ).toThrow(LocalHarnessEnvError);
  });

  it("will not let a scoped value point the CLI at a different shell", () => {
    expect(() =>
      buildLocalHarnessEnv({
        syntheticHome: WIN_HOME,
        sessionRoot: WIN_ROOT,
        platform: "win32",
        base: {},
        scoped: { CLAUDE_CODE_GIT_BASH_PATH: "C:\\evil\\bash.exe" },
      }),
    ).toThrow(/not allowed/);
  });
});
