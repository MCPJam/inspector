/**
 * `resolveSecretFile` — how `--secret-file` creates the webhook secret.
 *
 * What is proven: the secret only ever lands in a 0600 file (created that way,
 * or chmodded before the write), nothing but the secret file is created, and a
 * dangling symlink is refused. Not covered: a file that appears between the
 * existence check and the create (the EEXIST branch that reads the winner), and
 * an fchmod failure on an empty file we do not own. Neither can be reached
 * from one process without widening the module's API or a second user. A
 * write that fails partway (cleared by truncating) isn't covered either: a
 * file-size limit doesn't make the write fail on macOS.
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
import { resolveSecretFile } from "../src/lib/events-secret.js";

const posix = process.platform !== "win32";
const root = posix && process.getuid?.() === 0;

function withDir(run: (dir: string, file: string) => void, name = "webhook.secret"): void {
  const dir = mkdtempSync(path.join(tmpdir(), "mcpjam-events-secret-"));
  try {
    run(dir, path.join(dir, name));
  } finally {
    chmodSync(dir, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
}

const noWarning = () => assert.fail("no warning expected");

describe("resolveSecretFile", () => {
  test("creates a missing file with a valid secret at 0600 and nothing else", () => {
    withDir((dir, file) => {
      const resolved = resolveSecretFile(file, noWarning);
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
      const resolved = resolveSecretFile(file, noWarning);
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

  test("an empty 0644 file ends 0600 holding a valid secret", { skip: !posix }, () => {
    withDir((dir, file) => {
      writeFileSync(file, "");
      chmodSync(file, 0o644);
      const resolved = resolveSecretFile(file, noWarning);
      assert.equal(resolved.source, "generated");
      assert.ok(isValidWebhookSecret(resolved.secret));
      assert.equal(readFileSync(file, "utf8").trim(), resolved.secret);
      assert.equal(statSync(file).mode & 0o777, 0o600);
      assert.deepEqual(readdirSync(dir), ["webhook.secret"]);
    });
  });

  test("a basename near the 255-character limit works", () => {
    withDir((dir, file) => {
      const resolved = resolveSecretFile(file, noWarning);
      assert.equal(readFileSync(file, "utf8").trim(), resolved.secret);
      assert.equal(readdirSync(dir).length, 1);
    }, "s".repeat(250));
  });

  test(
    "an empty 0600 file in a read-only directory is initialized",
    { skip: !posix || root },
    () => {
      withDir((dir, file) => {
        writeFileSync(file, "", { mode: 0o600 });
        chmodSync(dir, 0o500);
        const resolved = resolveSecretFile(file, noWarning);
        assert.equal(resolved.source, "generated");
        assert.equal(readFileSync(file, "utf8").trim(), resolved.secret);
      });
    },
  );

  test("a symlink to an empty file is a usage error, and the file it points to is untouched", { skip: !posix }, () => {
    withDir((dir, file) => {
      const target = path.join(dir, "target");
      writeFileSync(target, "", { mode: 0o644 });
      chmodSync(target, 0o644);
      symlinkSync(target, file);
      assert.throws(() => resolveSecretFile(file, () => {}), /is a symlink/);
      assert.equal(readFileSync(target, "utf8"), "");
      assert.equal(statSync(target).mode & 0o777, 0o644);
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
