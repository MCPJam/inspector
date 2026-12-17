import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkPluginLaunch } from "../launch-guards.js";

const posixOnly = process.platform === "win32" ? it.skip : it;

describe("checkPluginLaunch", () => {
  let base: string;
  let root: string;
  let dataDir: string;
  /** A PATH holding only the Node binary running this test. */
  const env = { PATH: path.dirname(process.execPath) };
  const node = path.basename(process.execPath);
  const local = { remote: false, declaredCommand: node };

  beforeEach(async () => {
    base = await mkdtemp(path.join(tmpdir(), "plugin-launch-"));
    root = path.join(base, "root");
    dataDir = path.join(base, "data");
    await mkdir(path.join(root, "bin"), { recursive: true });
    await mkdir(path.join(root, "..config"), { recursive: true });
    await mkdir(dataDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  const launch = (workingDirectory: string, command = node) => ({
    command,
    env,
    workingDirectory,
  });

  it("runs in the plugin root, a folder inside it, or the data directory", async () => {
    for (const cwd of [root, path.join(root, "..config"), dataDir]) {
      expect(
        await checkPluginLaunch(launch(cwd), { root, dataDir }, local),
      ).toBeNull();
    }
  });

  it("refuses a working directory outside both", async () => {
    expect(
      await checkPluginLaunch(launch(base), { root, dataDir }, local),
    ).toEqual({ reason: "working_directory_outside_plugin" });
  });

  posixOnly("refuses a data-directory symlink that leads outside", async () => {
    const outside = path.join(base, "outside");
    await mkdir(outside);
    await symlink(outside, path.join(dataDir, "escape"));
    expect(
      await checkPluginLaunch(
        launch(path.join(dataDir, "escape")),
        { root, dataDir },
        local,
      ),
    ).toEqual({ reason: "working_directory_outside_plugin" });
  });

  it("refuses a working directory that does not exist", async () => {
    expect(
      await checkPluginLaunch(
        launch(path.join(root, "missing")),
        { root, dataDir },
        local,
      ),
    ).toEqual({ reason: "working_directory_missing" });
  });

  it("names a runtime that is not on the PATH", async () => {
    expect(
      await checkPluginLaunch(
        launch(root, "definitely-not-a-runtime"),
        { root, dataDir },
        { remote: false, declaredCommand: "definitely-not-a-runtime" },
      ),
    ).toEqual({
      reason: "runtime_not_found",
      command: "definitely-not-a-runtime",
    });
  });

  // PATHEXT shims are how Windows installs runtimes such as `uvx` and `npx`.
  it.skipIf(process.platform !== "win32")(
    "finds a runtime installed as a PATHEXT shim",
    async () => {
      const shims = path.join(base, "shims");
      await mkdir(shims);
      await writeFile(path.join(shims, "uvx.cmd"), "@echo off\r\n");
      const shimmed = { command: "uvx", env: { PATH: shims }, workingDirectory: root };
      expect(
        await checkPluginLaunch(shimmed, { root, dataDir }, {
          remote: false,
          declaredCommand: "uvx",
        }),
      ).toBeNull();
    },
  );

  it.skipIf(process.platform !== "win32")(
    "finds a runtime in a quoted PATH entry",
    async () => {
      const shims = path.join(base, "runtime tools");
      await mkdir(shims);
      await writeFile(path.join(shims, "uvx.cmd"), "@echo off\r\n");
      const quoted = {
        command: "uvx",
        env: { PATH: `"${shims}"` },
        workingDirectory: root,
      };
      expect(
        await checkPluginLaunch(quoted, { root, dataDir }, {
          remote: false,
          declaredCommand: "uvx",
        }),
      ).toBeNull();
    },
  );

  it.skipIf(process.platform !== "win32")(
    "reads the PATH from a server environment that spells it Path",
    async () => {
      const shims = path.join(base, "shims");
      await mkdir(shims);
      await writeFile(
        path.join(shims, "path-key-runtime.cmd"),
        "@echo off\r\n",
      );
      expect(
        await checkPluginLaunch(
          {
            command: "path-key-runtime",
            env: { Path: shims },
            workingDirectory: root,
          },
          { root, dataDir },
          { remote: false, declaredCommand: "path-key-runtime" },
        ),
      ).toBeNull();
    },
  );

  // cross-spawn's `which` treats an empty PATH or PATHEXT as unset.
  it.skipIf(process.platform !== "win32")(
    "searches this process's PATH and PATHEXT when the server's are empty",
    async () => {
      const shims = path.join(base, "shims");
      await mkdir(shims);
      await writeFile(
        path.join(shims, "empty-path-runtime.cmd"),
        "@echo off\r\n",
      );
      vi.stubEnv("PATH", shims);
      vi.stubEnv("PATHEXT", "");
      try {
        expect(
          await checkPluginLaunch(
            {
              command: "empty-path-runtime",
              env: { Path: "" },
              workingDirectory: root,
            },
            { root, dataDir },
            { remote: false, declaredCommand: "empty-path-runtime" },
          ),
        ).toBeNull();
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  // The transport lays the server's environment over this process's, so both
  // `PATH` and `Path` can reach the spawn, which then searches each of them.
  it.skipIf(process.platform !== "win32")(
    "finds a runtime on this process's PATH when the server sets Path",
    async () => {
      const shims = path.join(base, "shims");
      await mkdir(shims);
      await writeFile(
        path.join(shims, "two-path-runtime.cmd"),
        "@echo off\r\n",
      );
      vi.stubEnv("PATH", shims);
      try {
        expect(
          await checkPluginLaunch(
            {
              command: "two-path-runtime",
              env: { Path: root },
              workingDirectory: root,
            },
            { root, dataDir },
            { remote: false, declaredCommand: "two-path-runtime" },
          ),
        ).toBeNull();
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it.skipIf(process.platform !== "win32")(
    "tries the suffixes in the server's own PATHEXT",
    async () => {
      const shims = path.join(base, "shims");
      await mkdir(shims);
      await writeFile(
        path.join(shims, "pathext-runtime.xyz"),
        "#!/usr/bin/env node\n",
      );
      expect(
        await checkPluginLaunch(
          {
            command: "pathext-runtime",
            env: { PATH: shims, PATHEXT: ".XYZ" },
            workingDirectory: root,
          },
          { root, dataDir },
          { remote: false, declaredCommand: "pathext-runtime" },
        ),
      ).toBeNull();
    },
  );

  // An app execution alias cannot be made by a test, so this uses one the
  // machine already has, such as winget.exe or python.exe.
  const windowsApps = path.join(
    process.env.LOCALAPPDATA ?? "",
    "Microsoft",
    "WindowsApps",
  );
  const appAlias =
    process.platform === "win32" && existsSync(windowsApps)
      ? readdirSync(windowsApps, { withFileTypes: true }).find(
          (entry) => entry.isSymbolicLink() && entry.name.endsWith(".exe"),
        )
      : undefined;
  it.skipIf(appAlias === undefined)(
    "finds a runtime installed as an app execution alias",
    async () => {
      const command = path.basename(appAlias!.name, ".exe");
      expect(
        await checkPluginLaunch(
          { command, env: { PATH: windowsApps }, workingDirectory: root },
          { root, dataDir },
          { remote: false, declaredCommand: command },
        ),
      ).toBeNull();
    },
  );

  // cross-spawn retries without a suffix and runs the file by its shebang.
  it.skipIf(process.platform !== "win32")(
    "finds an extensionless script on the PATH",
    async () => {
      const scripts = path.join(base, "scripts");
      await mkdir(scripts);
      await writeFile(path.join(scripts, "server"), "#!/usr/bin/env node\n");
      const bare = {
        command: "server",
        env: { PATH: scripts },
        workingDirectory: root,
      };
      expect(
        await checkPluginLaunch(bare, { root, dataDir }, {
          remote: false,
          declaredCommand: "server",
        }),
      ).toBeNull();
      expect(
        await checkPluginLaunch(
          { ...bare, command: "other-server" },
          { root, dataDir },
          { remote: false, declaredCommand: "other-server" },
        ),
      ).toEqual({ reason: "runtime_not_found", command: "other-server" });
    },
  );

  posixOnly("runs a bundle executable only once it is executable", async () => {
    const server = path.join(root, "bin", "server");
    await writeFile(server, "#!/bin/sh\n");
    const declared = {
      remote: false,
      declaredCommand: "${PLUGIN_ROOT}/bin/server",
    };
    expect(
      await checkPluginLaunch(
        launch(root, server),
        { root, dataDir },
        declared,
      ),
    ).toEqual({
      reason: "command_not_executable",
      command: "${PLUGIN_ROOT}/bin/server",
    });
    await chmod(server, 0o755);
    expect(
      await checkPluginLaunch(
        launch(root, server),
        { root, dataDir },
        declared,
      ),
    ).toBeNull();
  });

  posixOnly("searches the PATH as the spawn does", async () => {
    for (const file of ["root-server", "bin/path-server", "sub/sub-server"]) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), "#!/bin/sh\nexit 0\n");
      await chmod(path.join(root, file), 0o755);
    }
    // A working directory reached through a symlink: `..` leaves where the
    // link points, not where it sits.
    const alias = path.join(dataDir, "alias");
    await symlink(path.join(root, "sub"), alias);
    const cases = [
      { command: "path-server", PATH: "./bin" },
      { command: "path-server", PATH: "/nowhere:bin" },
      { command: "path-server", PATH: "." },
      { command: "root-server", PATH: "/nowhere::/elsewhere" },
      { command: "root-server", PATH: "" },
      { command: "root-server", PATH: "/nowhere" },
      { command: "./sub/sub-server", PATH: "/nowhere" },
      { command: "path-server", PATH: "../bin", cwd: alias },
      { command: "sub-server", PATH: ":", cwd: alias },
    ];
    for (const { command, PATH, cwd = root } of cases) {
      const spawned = spawnSync(command, [], { cwd, env: { PATH } });
      const refused = await checkPluginLaunch(
        { command, env: { PATH }, workingDirectory: cwd },
        { root, dataDir },
        { remote: false, declaredCommand: command },
      );
      expect({ command, PATH, cwd, runs: refused === null }).toEqual({
        command,
        PATH,
        cwd,
        runs: spawned.status === 0,
      });
    }
  });

  it("holds a launch in a box to its paths alone", async () => {
    const remote = { remote: true, declaredCommand: "uvx" };
    const boxRoots = { root: "/box/plugin", dataDir: "/box/data" };
    for (const cwd of ["/box/plugin", "/box/plugin/sub", "/box/data/x"]) {
      expect(
        await checkPluginLaunch(launch(cwd, "uvx"), boxRoots, remote),
      ).toBeNull();
    }
    for (const cwd of ["/box/plugin/../etc", "/box", "/etc"]) {
      expect(
        await checkPluginLaunch(launch(cwd, "uvx"), boxRoots, remote),
      ).toEqual({ reason: "working_directory_outside_plugin" });
    }
  });
});
