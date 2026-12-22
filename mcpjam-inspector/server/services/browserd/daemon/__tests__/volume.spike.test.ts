import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import { exportBrowserProfileArchive } from "../../profile-archive";
import { reclaimVolumeProfile } from "../volume-profile";

it
  .skipIf(
    process.env.RUN_BROWSERD_SPIKE !== "true" || process.platform !== "linux",
  )
  .each(["snapshot", "import", "malformed", "SIGTERM"])(
  "boots the shipped daemon on a stale volume and flushes Chromium on %s",
  async (mode) => {
    const socket = createServer().listen(0, "127.0.0.1");
    await once(socket, "listening");
    const addr = socket.address();
    socket.close();
    if (!addr || typeof addr === "string") throw new Error("no port");
    const dir = await mkdtemp(join(tmpdir(), "volume-"));
    const token = "synthetic-volume-token";
    await symlink("previous-host-2147483647", join(dir, "SingletonLock"));
    const archive = join(dir, "profile.tar.gz");
    if (mode !== "SIGTERM") {
      await mkdir(join(dir, "Default"));
      const path = join(dir, "Default", "Preferences");
      const crashed = '{"profile":{"exit_type":"Crashed"}}';
      await writeFile(path, mode === "malformed" ? "not-json" : crashed);
      if (mode === "import") {
        await writeFile(archive, await exportBrowserProfileArchive(dir));
        await rm(path);
      }
    }
    const child = spawn(
      process.execPath,
      [join(__dirname, "../../dist/mcpjam-browserd.mjs")],
      {
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          MCPJAM_BROWSERD_HOST: "127.0.0.1",
          MCPJAM_BROWSERD_HEADLESS: "true",
          MCPJAM_BROWSERD_PORT: String(addr.port),
          MCPJAM_BROWSERD_TOKEN: token,
          MCPJAM_BROWSERD_USER_DATA_DIR: dir,
          MCPJAM_BROWSERD_PROFILE_ARCHIVE:
            mode === "import" ? archive : undefined,
          MCPJAM_BROWSERD_SINGLE_WRITER: "1",
        },
      },
    );
    let logs = "";
    child.stderr.on("data", (chunk) => (logs += chunk));
    const exit = once(child, "exit");
    try {
      const [line] = await Promise.race([once(child.stdout, "data"), exit]);
      expect(String(line)).toContain('"listening"');
      const { bootId } = JSON.parse(String(line));
      await expect(reclaimVolumeProfile(dir)).rejects.toThrow("profile_in_use");
      if (mode === "SIGTERM") {
        child.kill();
        expect((await exit)[0]).toBe(0);
      } else {
        const res = await fetch(`http://127.0.0.1:${addr.port}/v1/lifecycle`, {
          method: "POST",
          headers: { "X-MCPJam-Browserd-Token": token },
          body: JSON.stringify({
            action: "stop_for_snapshot",
            bootId,
            operationId: "pause",
          }),
        });
        expect(res.status).toBe(200);
        const health = await fetch(`http://127.0.0.1:${addr.port}/healthz`);
        expect(health.status).toBe(200);
        expect(await health.json()).toEqual({
          ok: true,
          state: "stopped_for_snapshot",
        });
      }
      expect(
        (await readdir(dir)).filter((name) => name.startsWith("Singleton")),
      ).toEqual([]);
      const prefs = JSON.parse(
        await readFile(join(dir, "Default", "Preferences"), "utf8"),
      );
      expect(prefs.profile.exit_type).toBe("Normal");
      expect(logs.includes(token)).toBe(false);
    } finally {
      child.kill();
      await exit;
      await rm(dir, { recursive: true, force: true });
    }
  },
  30000,
);
