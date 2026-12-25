import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
// The pack build script, imported for its digest implementation. It only runs
// its `main()` when it is the entry point, so importing it is side-effect free.
// eslint-disable-next-line import/extensions -- plain ESM script with a hand-written .d.mts
import {
  archiveListArgs,
  collectPackLicenses,
  CYCLONEDX_NPM,
  computeTreeDigest as buildScriptDigest,
  flattenHardLinks,
} from "../../../../../scripts/build-local-harness-pack.mjs";
import { LOCAL_HARNESS_MANIFEST } from "../compatibility.js";
import {
  EXPECTED_PACK_VERSIONS,
  PACK_RECORDS,
  PACK_TREE_DIGESTS,
} from "../pack-digests.generated.js";
import { computeTreeDigest } from "../runtime-identity.js";
import type { LocalPackTarget } from "../targets.js";

let base: string;

beforeAll(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "mcpjam-packdigest-")));
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("the pack build and the server agree on what a digest is", () => {
  it("produces the same digest for the same tree", async () => {
    // The build script duplicates `computeTreeDigest` because it is plain ESM
    // run by a bare Node in CI and cannot import the server's TypeScript. That
    // duplication is only safe if something proves the two agree — a drift
    // here would mean CI records a digest no Inspector can ever match, and
    // every install would fail verification with no obvious cause.
    const root = join(base, "tree");
    await mkdir(join(root, "bin"), { recursive: true });
    await mkdir(join(root, "node_modules", "@scope", "pkg"), {
      recursive: true,
    });
    await writeFile(join(root, "bridge.mjs"), "export const a = 1;\n");
    await writeFile(join(root, "launcher.mjs"), "import './bridge.mjs';\n");
    await writeFile(join(root, "bin", "node"), "#!/bin/sh\nexit 0\n");
    await chmod(join(root, "bin", "node"), 0o755);
    await writeFile(
      join(root, "node_modules", "@scope", "pkg", "index.js"),
      "module.exports = 1;\n",
    );
    // A file with the same content but no executable bit, because the bit is
    // in the digest and both implementations have to agree that it is.
    await writeFile(join(root, "notnode"), "#!/bin/sh\nexit 0\n");

    expect(buildScriptDigest(root).digest).toBe(await computeTreeDigest(root));
  });

  // NTFS has no execute bit to flip, so every file digests as non-executable.
  it.skipIf(process.platform === "win32")("agrees that the executable bit changes the digest", async () => {
    const root = join(base, "mode");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "x"), "same bytes\n");
    const before = buildScriptDigest(root).digest;
    await chmod(join(root, "x"), 0o755);
    const after = buildScriptDigest(root).digest;
    expect(after).not.toBe(before);
    expect(after).toBe(await computeTreeDigest(root));
  });
});

describe("the archive is read back with the tar that wrote it", () => {
  it("lists a Windows path with GNU tar as a local file, not a remote host", () => {
    // The 1.0.0 win32 build wrote its archive and then failed listing it:
    // GNU tar read `D:\a\_temp\…` as `host:path` ("Cannot connect to D").
    // Conformance builds with --skip-archive, so only a real publish reached it.
    const archive = "D:\\a\\_temp\\pack-out\\pack.tar.gz";
    expect(archiveListArgs({ bin: "tar", gnu: true }, archive)).toEqual([
      "--force-local",
      "-tzf",
      archive,
    ]);
    // bsdtar has no such flag and would refuse it.
    expect(archiveListArgs({ bin: "tar", gnu: false }, archive)).toEqual([
      "-tzf",
      archive,
    ]);
  });
});

describe("a staged pack has no hardlinks left in it", () => {
  it("gives every shared inode its own file, without changing the digest", async () => {
    // The bug this exists to keep out: pnpm hardlinks out of its store, GNU
    // tar records the later paths as hardlink ENTRIES, and the installer's
    // extractor accepts only regular files and directories — so those files
    // never landed and every install failed its digest check. Found by running
    // the real build and the real installer against a real 494 MB pack, not by
    // reading the code, which is why it is pinned here.
    const root = join(base, "hardlinks");
    await mkdir(join(root, "node_modules", "pkg"), { recursive: true });
    await writeFile(join(root, "shared.js"), "module.exports = 1;\n");
    await chmod(join(root, "shared.js"), 0o755);
    await link(
      join(root, "shared.js"),
      join(root, "node_modules", "pkg", "index.js"),
    );
    expect((await stat(join(root, "shared.js"))).nlink).toBe(2);

    const before = buildScriptDigest(root).digest;
    expect(flattenHardLinks(root)).toBeGreaterThan(0);

    // Two files now, not two names for one file…
    const a = await stat(join(root, "shared.js"));
    const b = await stat(join(root, "node_modules", "pkg", "index.js"));
    expect(a.nlink).toBe(1);
    expect(b.nlink).toBe(1);
    expect(a.ino).not.toBe(b.ino);

    // …with the same bytes and the same mode, so the digest the manifest
    // records is the digest of the tree that was staged.
    expect(await readFile(join(root, "shared.js"), "utf8")).toBe(
      "module.exports = 1;\n",
    );
    // NTFS reports 0o666 whatever chmod asked for.
    if (process.platform !== "win32") expect(a.mode & 0o777).toBe(0o755);
    expect(buildScriptDigest(root).digest).toBe(before);
    expect(await computeTreeDigest(root)).toBe(before);
  });

  it("leaves a tree that never shared an inode alone", async () => {
    const root = join(base, "no-hardlinks");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "a.js"), "1\n");
    await writeFile(join(root, "b.js"), "1\n");
    // Same content, separate inodes: dedup is tar's idea, not the tree's.
    expect(flattenHardLinks(root)).toBe(0);
  });
});

describe("the generated digest table", () => {
  it("has an entry shape the manifest and installer can both read", () => {
    for (const [harnessId, byTarget] of Object.entries(PACK_RECORDS)) {
      for (const [target, record] of Object.entries(byTarget)) {
        expect(record.treeDigest).toMatch(/^sha256:[0-9a-f]{64}$/);
        expect(record.packVersion.length).toBeGreaterThan(0);
        // The two tables are generated together and must not disagree: the
        // manifest reads one, the installer reads the other.
        expect(
          PACK_TREE_DIGESTS[harnessId as "claude-code"][
            target as LocalPackTarget
          ],
        ).toBe(record.treeDigest);
      }
    }
  });

  it("stays in step with the manifest, so no platform claims a pack it has none for", () => {
    // The freshness ratchet, and it has to assert the REAL invariant rather
    // than that the manifest equals the table it is assigned from — which it
    // does by construction in `compatibility.ts`, and which therefore cannot
    // fail. What can fail, and is what a user would meet, is a manifest that
    // calls a platform native while no pack digest admits any machine of that
    // platform: `resolveManagedBundle` then answers `bundle-absent` after the
    // user has already consented.
    for (const manifest of Object.values(LOCAL_HARNESS_MANIFEST)) {
      if (manifest.runtime.source !== "managed-bundle") continue;
      const targets = Object.keys(manifest.runtime.bundleDigest);
      if (targets.length === 0) {
        // The repo state before any pack build. Every platform then refuses
        // identically at install time ("no runtime pack has been built for
        // darwin-arm64"), which is uniform and honest — and is why the launch
        // checklist makes building the packs a hard release blocker. The
        // ratchet arms itself as soon as the first target lands.
        continue;
      }
      for (const platform of manifest.nativePlatforms) {
        expect(
          targets.filter((target) => target.startsWith(`${platform}-`)),
          `${manifest.harnessId} calls ${platform} native with no pack digest`,
        ).not.toHaveLength(0);
      }
    }
  });

  it("keys the two generated tables identically, in both directions", () => {
    // One table feeds the manifest and the other feeds the installer. A target
    // in only one of them is a machine that either downloads a pack it cannot
    // verify or verifies against a pack it will never download.
    for (const harnessId of Object.keys(PACK_RECORDS) as Array<
      keyof typeof PACK_RECORDS
    >) {
      expect(Object.keys(PACK_RECORDS[harnessId]).sort()).toEqual(
        Object.keys(PACK_TREE_DIGESTS[harnessId]).sort(),
      );
    }
  });

  it("names a pack version for a harness whenever it names any of its digests", () => {
    // Per harness: each harness's pack is released on its own, so one having
    // been built says nothing about another.
    for (const harnessId of Object.keys(PACK_RECORDS) as Array<
      keyof typeof PACK_RECORDS
    >) {
      const built = Object.keys(PACK_RECORDS[harnessId]).length > 0;
      if (!built) {
        // Before this harness's pack build has ever run: empty, and therefore
        // no platform can resolve its runtime.
        expect(EXPECTED_PACK_VERSIONS[harnessId], harnessId).toBe("");
        continue;
      }
      expect(EXPECTED_PACK_VERSIONS[harnessId].length).toBeGreaterThan(0);
      for (const record of Object.values(PACK_RECORDS[harnessId])) {
        expect(record?.packVersion).toBe(EXPECTED_PACK_VERSIONS[harnessId]);
      }
    }
  });

  it("covers every supported harness in all three tables", () => {
    for (const table of [PACK_RECORDS, PACK_TREE_DIGESTS, EXPECTED_PACK_VERSIONS]) {
      expect(Object.keys(table).sort()).toEqual(Object.keys(LOCAL_HARNESS_MANIFEST).sort());
    }
  });
});

describe("the SBOM generator cannot change what is signed", () => {
  const source = readFileSync(new URL("../../../../../scripts/build-local-harness-pack.mjs", import.meta.url), "utf8");

  it("is pinned to an exact version", () => {
    expect(CYCLONEDX_NPM).toMatch(/^@cyclonedx\/cyclonedx-npm@\d+\.\d+\.\d+$/);
    expect(source).not.toMatch(/"@cyclonedx\/cyclonedx-npm"(?!@)/);
  });

  it("runs only after the archive is sealed and signed, outside the pack, and re-digests it", () => {
    const sealed = source.indexOf('console.log("[pack] manifest signed")');
    const generated = source.indexOf("CYCLONEDX_NPM, \"--output-format\"");
    expect(sealed).toBeGreaterThan(0);
    expect(generated).toBeGreaterThan(sealed);
    expect(source).toMatch(/cwd: scratch,/);
    expect(source).toMatch(/computeTreeDigest\(packRoot\)\.digest !== digest/);
  });
});

describe("pack inventory", () => {
  it("lists packages from both the vendor tree and the staged OpenCode config kit", async () => {
    const root = join(base, "inventory");
    const kit = "mcpjam-plugin-config";
    for (const [path, name, version] of [
      ["node_modules/vendor", "vendor", "1.0.0"],
      [`${kit}/node_modules/@opencode-ai/plugin`, "@opencode-ai/plugin", "1.18.34"],
      [`${kit}/node_modules/@opencode-ai/plugin/node_modules/effect`, "effect", "4.0.0-beta.83"],
    ]) {
      await mkdir(join(root, path), { recursive: true });
      await writeFile(join(root, path, "package.json"), JSON.stringify({ name, version, license: "MIT" }));
    }

    expect(collectPackLicenses(root, ["", kit])).toEqual({
      "vendor@1.0.0": "MIT",
      "@opencode-ai/plugin@1.18.34": "MIT",
      "effect@4.0.0-beta.83": "MIT",
    });
  });
});
