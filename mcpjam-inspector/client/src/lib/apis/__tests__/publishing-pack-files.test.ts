import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash, webcrypto } from "node:crypto";
import { Blob } from "node:buffer";
import { readPublishingPackFile } from "../publishing-pack-files";

const original = new Uint8Array([80, 75, 3, 4, 0, 2]);
const file = {
  url: "https://storage.example/immutable.zip",
  sha256: createHash("sha256").update(original).digest("hex"),
  filename: "plugin.zip",
};
describe("immutable publishing pack download", () => {
  beforeEach(() => {
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal("Blob", Blob);
  });
  afterEach(() => vi.unstubAllGlobals());
  it("returns the exact saved bytes without sending Inspector credentials", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(original));
    vi.stubGlobal("fetch", fetch);
    const blob = await readPublishingPackFile(file);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(original);
    expect(fetch).toHaveBeenCalledWith(file.url, { credentials: "omit" });
  });
  it("refuses to use mismatched bytes for a reviewer rehearsal or download", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(new Uint8Array([80, 75, 1]))),
    );
    await expect(readPublishingPackFile(file)).rejects.toThrow("did not match");
  });
});
