import assert from "node:assert/strict";
import test from "node:test";
import { manifestProblems, packageImports, requiredPeers } from "../scripts/imports.mjs";

const inspector = {
  dependencies: { ai: "7.0.137", zod: "^4.6.5", "@ai-sdk/harness-acp": "1.0.97", sharp: "^0.35.4" },
};

test("lists the packages a bundle imports, statically or by a literal import()", async () => {
  const source = [
    'import { z } from "zod";',
    'import { streamText } from "ai/rsc";',
    'import fs from "node:fs";',
    'import path from "path";',
    'import local from "./local.js";',
    'const sharp = await import("sharp");',
    "const computed = await import(name);",
  ].join("\n");
  assert.deepEqual(await packageImports(source), ["ai", "sharp", "zod"]);
});

test("a manifest that matches the bundle and the Inspector has no problems", () => {
  const manifest = {
    dependencies: { ai: "7.0.137", zod: "^4.6.5", "@ai-sdk/harness-acp": "1.0.97" },
    optionalDependencies: { sharp: "^0.35.4" },
  };
  assert.deepEqual(manifestProblems(["ai", "electron", "playwright-core", "sharp", "zod"], manifest, inspector), []);
});

test("says what to add, remove or realign", () => {
  const manifest = {
    dependencies: { ai: "7.0.100", jszip: "^3.10.2", "@ai-sdk/harness-acp": "1.0.97" },
  };
  assert.deepEqual(manifestProblems(["ai", "zod"], manifest, inspector), [
    'The engine imports zod, which eval-engine/package.json doesn\'t declare: add "zod": "^4.6.5".',
    "eval-engine/package.json declares ai 7.0.100, and the Inspector installs 7.0.137: use the Inspector's.",
    "eval-engine/package.json declares jszip, which the engine no longer needs: remove it.",
  ]);
});

test("declares the peers its packages require, at any version where the Inspector declares none", () => {
  const readManifest = (name) =>
    ({
      "@modelcontextprotocol/ext-apps": {
        peerDependencies: { "@modelcontextprotocol/sdk": "^1.29.0", react: "^19", zod: "^4" },
        peerDependenciesMeta: { react: { optional: true } },
      },
    })[name] ?? {};
  const manifest = { dependencies: { "@modelcontextprotocol/ext-apps": "^1.7.4", zod: "^4.6.5", "@ai-sdk/harness-acp": "1.0.97" } };
  const app = { dependencies: { "@modelcontextprotocol/ext-apps": "^1.7.4", zod: "^4.6.5", "@ai-sdk/harness-acp": "1.0.97" } };
  const peers = requiredPeers(manifest, readManifest);
  assert.deepEqual([...peers], [["@modelcontextprotocol/sdk", ["@modelcontextprotocol/ext-apps"]], ["zod", ["@modelcontextprotocol/ext-apps"]]]);
  assert.deepEqual(manifestProblems(["@modelcontextprotocol/ext-apps"], manifest, app, peers), [
    '@modelcontextprotocol/ext-apps needs @modelcontextprotocol/sdk as a peer, which eval-engine/package.json doesn\'t declare: add "@modelcontextprotocol/sdk": "<the version the Inspector installs>".',
  ]);
  const withPeer = { dependencies: { ...manifest.dependencies, "@modelcontextprotocol/sdk": "^1.32.1" } };
  assert.deepEqual(manifestProblems(["@modelcontextprotocol/ext-apps"], withPeer, app, requiredPeers(withPeer, readManifest)), []);
});
