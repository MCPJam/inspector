import assert from "node:assert/strict";
import { test } from "node:test";
import { extractPackZip } from "../local-harness-pack-zip.mjs";

test("Windows uses system bsdtar even with Git Bash first on PATH", (t) => {
  const file = String.raw`D:\runner temp\node.zip`;
  const into = String.raw`D:\pack out`;
  const run = t.mock.fn();
  extractPackZip(file, into, {
    platform: "win32",
    systemRoot: String.raw`C:\Windows`,
    run,
  });
  assert.deepEqual(
    run.mock.calls.map((call) => call.arguments),
    [
      [
        String.raw`C:\Windows\System32\tar.exe`,
        ["-xf", file, "-C", into],
        { stdio: "inherit" },
      ],
    ],
  );
});

test("Windows surfaces extraction errors instead of masking them with missing unzip", (t) => {
  const run = t.mock.fn(() => {
    throw new Error("invalid ZIP");
  });
  assert.throws(
    () =>
      extractPackZip("agent-cli.zip", "out", {
        platform: "win32",
        systemRoot: "C:\\Windows",
        run,
      }),
    /invalid ZIP/,
  );
  assert.equal(run.mock.callCount(), 1);
});

test("non-Windows hosts can still unpack a Windows ZIP with unzip", (t) => {
  const run = t.mock.fn();
  run.mock.mockImplementationOnce(() => {
    throw new Error("not a tar archive");
  });
  extractPackZip("node.zip", "out", { platform: "linux", run });
  assert.deepEqual(
    run.mock.calls.map((call) => call.arguments.slice(0, 2)),
    [
      ["tar", ["-xf", "node.zip", "-C", "out"]],
      ["unzip", ["-q", "node.zip", "-d", "out"]],
    ],
  );
});
