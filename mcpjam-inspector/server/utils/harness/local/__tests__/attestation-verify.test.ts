import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// eslint-disable-next-line import/extensions -- plain ESM script with a hand-written .d.mts
import { verifyAttestation } from "../../../../../scripts/local-harness-publication.mjs";

// A stand-in `gh` on PATH. It records overlapping runs (mkdir is atomic), and
// answers by the asset's name: `init-*` fails to start the verifier on its
// first call, `limit-*` hits the GitHub quota and `bad-*` is a real verdict.
const FAKE_GH = `#!/usr/bin/env bash
dir="$FAKE_GH_DIR"
if [ "$1" = api ] && [ "$2" = rate_limit ]; then
  echo checked >> "$dir/quota"
  echo "$FAKE_GH_QUOTA"
  exit 0
fi
echo "$3" >> "$dir/calls"
if ! mkdir "$dir/lock" 2>/dev/null; then echo overlap >> "$dir/overlaps"; fi
sleep 0.05
rmdir "$dir/lock" 2>/dev/null
name="$(basename "$3")"
case "$name" in
  init-*)
    if [ ! -f "$dir/init-seen-$name" ]; then
      touch "$dir/init-seen-$name"
      echo "Error: failed to choose verifier based on provided bundle issuer: public good verifier is not available (initialization may have failed)" >&2
      exit 1
    fi ;;
  limit-*)
    if [ ! -f "$dir/rate-seen-$name" ]; then
      touch "$dir/rate-seen-$name"
      echo "Error: HTTP 403: API rate limit exceeded for installation. (https://api.github.com/repos/MCPJam/inspector/attestations/sha256:test)" >&2
      exit 1
    fi ;;
  bad-*) echo "Error: verifying with issuer: no matching attestation" >&2; exit 1 ;;
esac
exit 0
`;

describe("verifyAttestation", () => {
  let dir: string;
  let path: string | undefined;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fake-gh-"));
    writeFileSync(join(dir, "gh"), FAKE_GH);
    chmodSync(join(dir, "gh"), 0o755);
    path = process.env.PATH;
    process.env.PATH = `${dir}:${path}`;
    process.env.FAKE_GH_DIR = dir;
    process.env.FAKE_GH_QUOTA = "1\t1";
  });

  afterEach(() => {
    process.env.PATH = path;
    delete process.env.FAKE_GH_DIR;
    delete process.env.FAKE_GH_QUOTA;
    rmSync(dir, { recursive: true, force: true });
  });

  const options = { repo: "MCPJam/inspector", workflow: ".github/workflows/local-harness-pack.yml" };
  const read = (name: string) => {
    try {
      return readFileSync(join(dir, name), "utf8").trim().split("\n").filter(Boolean);
    } catch {
      return [];
    }
  };

  it("runs one verification at a time and retries a verifier that failed to start", async () => {
    const results = await Promise.all(
      ["init-a.tar.gz", "ok-b.tar.gz", "init-c.json"].map((name) =>
        verifyAttestation(join(dir, name), options, { backoffMs: 1 }),
      ),
    );
    expect(results).toEqual([null, null, null]);
    expect(read("overlaps")).toEqual([]);
    expect(read("calls")).toHaveLength(5);
  });

  it("reports a real verdict without retrying it", async () => {
    const failure = await verifyAttestation(join(dir, "bad-d.tar.gz"), options, {
      backoffMs: 1,
      rateLimitDeadline: Date.now() + 60_000,
    });
    expect(failure).toMatch(/no matching attestation/);
    expect(read("calls")).toHaveLength(1);
    expect(read("quota")).toEqual([]);
  });

  it("retries the same attestation when the GitHub quota has reset", async () => {
    const asset = join(dir, "limit-a.tar.gz");
    const failure = await verifyAttestation(asset, options, { rateLimitDeadline: Date.now() + 60_000 });
    expect(failure).toBeNull();
    expect(read("calls")).toEqual([asset, asset]);
    expect(read("quota")).toEqual(["checked"]);
  });

  it("keeps the rate-limit failure when the reset is outside the retry budget", async () => {
    process.env.FAKE_GH_QUOTA = `0\t${Math.ceil(Date.now() / 1000) + 700}`;
    const asset = join(dir, "limit-b.tar.gz");
    const failure = await verifyAttestation(asset, options, { rateLimitDeadline: Date.now() + 60_000 });
    expect(failure).toMatch(/API rate limit exceeded for installation/);
    expect(read("calls")).toEqual([asset]);
    expect(read("quota")).toEqual(["checked"]);
  });
});
