import { mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readBrowserdConfig } from "../config";
import { reclaimVolumeProfile } from "../volume-profile";

it("requires explicit single-writer configuration and persistent mode", () => {
  const env = {
    MCPJAM_BROWSERD_TOKEN: "test",
    MCPJAM_BROWSERD_SINGLE_WRITER: "1",
  };
  expect(readBrowserdConfig(env).singleWriter).toBe(true);
  expect(
    readBrowserdConfig({ ...env, MCPJAM_BROWSERD_EPHEMERAL: "true" })
      .singleWriter,
  ).toBeFalsy();
  expect(
    readBrowserdConfig({ ...env, MCPJAM_BROWSERD_SINGLE_WRITER: "true" })
      .singleWriter,
  ).toBeFalsy();
});

it.skipIf(process.platform !== "linux")(
  "reclaims only singleton files on local PID reuse",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "profile-"));
    try {
      await symlink(`${hostname()}-${process.pid}`, join(dir, "SingletonLock"));
      for (const name of ["SingletonCookie", "SingletonSocket", "Local State"])
        await writeFile(join(dir, name), "");
      await reclaimVolumeProfile(dir);
      expect(await readdir(dir)).toEqual(["Local State"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
