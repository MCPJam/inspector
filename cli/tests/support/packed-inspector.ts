import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

// Exercise the installed CLI's real process boundary without downloading
// Inspector in CI. The shim stands in for a blocked or stalled npm registry.
export async function checkInspectorStartup(cliEntry: string, dir: string) {
  if (process.platform === "win32") return;
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}`;
  server.close();
  await once(server, "close");
  const shim = join(dir, "npx");
  const launch = (...flags: string[]) =>
    spawnSync(process.execPath, [
      cliEntry, "--format", "json", ...flags,
      "inspector", "start", "--inspector-url", url,
    ], {
      cwd: dir,
      encoding: "utf8",
      timeout: 15_000,
      env: {
        PATH: dir + ":" + process.env.PATH,
        HOME: dir,
        TMPDIR: dir,
        MCPJAM_TELEMETRY_DISABLED: "1",
        npm_config_offline: "true",
      },
    });

  writeFileSync(shim, "#!/bin/sh\nexit 42\n", { mode: 0o755 });
  const refused = launch();
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /may download @mcpjam\/inspector@latest/);
  assert.match(refused.stdout + refused.stderr, /exit code 42.*Check that npx/);

  writeFileSync(shim, "#!/bin/sh\necho $$ > startup.pid\nexec sleep 30\n");
  const stalled = launch("--quiet", "--timeout", "1200");
  assert.equal(stalled.status, 1, stalled.stderr);
  assert.match(stalled.stdout + stalled.stderr, /within 1200ms/);
  assert.doesNotMatch(stalled.stderr, /may download/);
  const pid = Number(readFileSync(join(dir, "startup.pid"), "utf8"));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
}
