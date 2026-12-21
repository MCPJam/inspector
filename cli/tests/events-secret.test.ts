/**
 * `resolveSecretFile` — how `--secret-file` creates the webhook secret.
 *
 * What is proven: the secret is never in a file at a looser mode than 0600
 * (the empty-file case replaces the inode instead of writing into it), a file
 * that appears after the existence check is read, not overwritten, and no
 * temp file is left behind.
 */
import assert from "node:assert/strict";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { describe } from "node:test";
import { generateWebhookSecret, isValidWebhookSecret } from "@mcpjam/sdk/events";
import { createExclusive, resolveSecretFile } from "../src/lib/events-secret.js";

const posix = process.platform !== "win32";

function withDir(run: (dir: string, file: string) => void): void {
  const dir = mkdtempSync(path.join(tmpdir(), "mcpjam-events-secret-"));
  try {
    run(dir, path.join(dir, "webhook.secret"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("resolveSecretFile", () => {
  test("creates a missing file with a valid secret at 0600 and leaves no temp file", () => {
    withDir((dir, file) => {
      const resolved = resolveSecretFile(file, () => assert.fail("no warning expected"));
      assert.equal(resolved.source, "generated");
      assert.ok(isValidWebhookSecret(resolved.secret));
      assert.equal(readFileSync(file, "utf8").trim(), resolved.secret);
      if (posix) assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.deepEqual(readdirSync(dir), ["webhook.secret"]);
    });
  });

  test("reads an existing valid file without rewriting it", () => {
    withDir((dir, file) => {
      const secret = generateWebhookSecret();
      writeFileSync(file, `${secret}\n`, { mode: 0o600 });
      const before = statSync(file);
      const resolved = resolveSecretFile(file, () => assert.fail("no warning expected"));
      assert.deepEqual(
        { secret: resolved.secret, source: resolved.source },
        { secret, source: "file" },
      );
      const after = statSync(file);
      assert.equal(after.ino, before.ino);
      assert.equal(after.mtimeMs, before.mtimeMs);
      assert.deepEqual(readdirSync(dir), ["webhook.secret"]);
    });
  });

  test(
    "replaces an empty 0644 file with a 0600 one instead of writing into the old inode",
    { skip: !posix },
    () => {
      withDir((dir, file) => {
        writeFileSync(file, "");
        chmodSync(file, 0o644);
        const before = statSync(file);
        const resolved = resolveSecretFile(file, () => assert.fail("no warning expected"));
        const after = statSync(file);
        assert.equal(resolved.source, "generated");
        assert.ok(isValidWebhookSecret(resolved.secret));
        assert.equal(readFileSync(file, "utf8").trim(), resolved.secret);
        assert.equal(after.mode & 0o777, 0o600);
        // A new inode is how we know the secret was never in the 0644 file.
        assert.notEqual(after.ino, before.ino);
        assert.deepEqual(readdirSync(dir), ["webhook.secret"]);
      });
    },
  );

  test("renaming over a symlink to an empty file replaces the link, not its target", { skip: !posix }, () => {
    withDir((dir, file) => {
      const target = path.join(dir, "target");
      writeFileSync(target, "");
      symlinkSync(target, file);
      const resolved = resolveSecretFile(file, () => {});
      assert.equal(readFileSync(target, "utf8"), "");
      assert.equal(readFileSync(file, "utf8").trim(), resolved.secret);
      assert.equal(statSync(file).mode & 0o777, 0o600);
    });
  });

  test("a dangling symlink is a usage error, never written through", { skip: !posix }, () => {
    withDir((dir, file) => {
      const target = path.join(dir, "gone");
      symlinkSync(target, file);
      assert.throws(() => resolveSecretFile(file, () => {}), /Cannot write --secret-file/);
      assert.throws(() => statSync(target), /ENOENT/);
      assert.deepEqual(readdirSync(dir).sort(), ["webhook.secret"]);
    });
  });
});

describe("createExclusive", () => {
  test("does not overwrite a file that appeared first and reports it lost", () => {
    withDir((dir, file) => {
      const winner = generateWebhookSecret();
      writeFileSync(file, `${winner}\n`, { mode: 0o600 });
      assert.equal(createExclusive(file, generateWebhookSecret()), false);
      assert.equal(readFileSync(file, "utf8").trim(), winner);
      assert.deepEqual(readdirSync(dir), ["webhook.secret"]);
    });
  });

  test("creates the file when nothing is there and reports it won", () => {
    withDir((dir, file) => {
      const secret = generateWebhookSecret();
      assert.equal(createExclusive(file, secret), true);
      assert.equal(readFileSync(file, "utf8").trim(), secret);
      assert.deepEqual(readdirSync(dir), ["webhook.secret"]);
    });
  });
});
