import { test } from "node:test";
import assert from "node:assert/strict";
import { projectBytes, storageLine } from "./pypi-storage.mjs";

test("sums every file's size from the Index API's JSON", () => {
  const index = {
    files: [
      { filename: "mcpjam-1.0.0b1-py3-none-win_amd64.whl", size: 37_000_000 },
      { filename: "mcpjam-1.0.0b1.tar.gz", size: 400_000 },
    ],
  };
  assert.equal(projectBytes(index), 37_400_000);
  assert.equal(storageLine("mcpjam", projectBytes(index), 2), "PyPI storage for mcpjam: 35.7 MiB in 2 files.");
});

test("prints GiB once the project passes one", () => {
  assert.equal(storageLine("mcpjam", 3 * 1024 ** 3, 70), "PyPI storage for mcpjam: 3.00 GiB in 70 files.");
});

test("refuses an answer it can't sum rather than printing a wrong total", () => {
  assert.throws(() => projectBytes({}), /no file list/);
  assert.throws(() => projectBytes({ files: [{ filename: "x.whl" }] }), /x\.whl without a size/);
});
