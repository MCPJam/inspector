import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { Command } from "commander";
import { registerReadinessCommands } from "../src/commands/readiness.js";
import { captureProcessOutput } from "./support/cli-run.js";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});
const bytes = Buffer.from([80, 75, 3, 4, 44, 3, 7]);
const sha256 = createHash("sha256").update(bytes).digest("hex");
const path =
  "/api/v1/projects/project-1/directory-submissions/sub-1/packs/revisions/3/download";
const privateUrl = "https://storage.example/immutable.zip?access=disposable";

function connect(checksum: string, response: () => Response) {
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/projects"))
      return Response.json({ items: [{ id: "project-1", name: "Library" }] });
    if (url.pathname === path) {
      assert.equal(url.searchParams.get("kind"), "plugin");
      return Response.json({
        url: privateUrl,
        filename: "plugin.zip",
        sha256: checksum,
      });
    }
    if (url.href === privateUrl) {
      assert.equal(new Headers(init?.headers).get("authorization"), null);
      return response();
    }
    throw new Error("Unexpected request path " + url.pathname);
  };
}
async function download(file: string) {
  const program = new Command().name("mcpjam").exitOverride();
  registerReadinessCommands(program);
  return await captureProcessOutput(() =>
    program.parseAsync(
      [
        "readiness",
        "submission",
        "pack",
        "download",
        "sub-1",
        "--project",
        "project-1",
        "--number",
        "3",
        "--kind",
        "plugin",
        "--out",
        file,
        "--api-key",
        "sk_test",
      ],
      { from: "user" },
    ),
  );
}

test("download writes verified revision bytes and prints the digest without the signed URL", async () => {
  const dir = await mkdtemp(join(tmpdir(), "publishing-pack-download-"));
  const file = join(dir, "plugin.zip");
  try {
    connect(sha256, () => new Response(bytes));
    const result = await download(file);
    assert.deepEqual(await readFile(file), bytes);
    assert.equal(JSON.parse(result.stdout).sha256, sha256);
    assert.ok(!result.stdout.includes(privateUrl));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
for (const [reason, checksum, response, error] of [
  ["mismatched digest", "0".repeat(64), () => new Response(bytes), /checksum/],
  [
    "expired signed link",
    sha256,
    () => new Response(null, { status: 403 }),
    /fresh download/,
  ],
] as const) {
  test("download preserves the existing file on failure: " + reason, async () => {
    const dir = await mkdtemp(join(tmpdir(), "publishing-pack-download-"));
    const file = join(dir, "plugin.zip");
    try {
      await writeFile(file, "existing revision");
      connect(checksum, response);
      await assert.rejects(download(file), error);
      assert.equal(await readFile(file, "utf8"), "existing revision");
      assert.deepEqual(await readdir(dir), ["plugin.zip"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
