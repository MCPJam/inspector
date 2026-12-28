/**
 * `mcpjam cloud sessions export` and `export-status`.
 *
 * What these pin: `export` asks for the export, polls it with the API's own
 * 25-second waits, downloads the parts in index order into one file and
 * prints a summary; it refuses to replace a file without `--force`; a part of
 * the wrong size leaves nothing behind; and it stops waiting after 30 minutes
 * with the export id. `export-status` reads the export.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import {
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { Command } from "commander";
import { registerSessionsCommands } from "../src/commands/sessions.js";
import { CliError } from "../src/lib/output.js";
import { addPlatformOptions } from "../src/lib/platform-command.js";
import { captureProcessOutput } from "./support/cli-run.js";

const PROJECT = {
  id: "project-1",
  name: "Checkout",
  description: null,
  icon: null,
  organizationId: "org-a",
  visibility: null,
  createdAt: 1,
  updatedAt: 2,
};

const EXPORTS = "/api/v1/projects/project-1/session-exports";
const PART_0 =
  '{"formatVersion":1,"session":{"id":"s1"}}\n{"formatVersion":1,"session":{"id":"s2"}}\n';
const PART_1 = '{"formatVersion":1,"session":{"id":"s3"}}\n';

const RUNNING = {
  exportId: "exp-1",
  status: "running",
  sessionCount: null,
  exportedCount: 0,
  skippedCount: 0,
  totalBytes: 0,
  error: null,
  createdAt: 1,
  readyAt: null,
  expiresAt: null,
  selection: { kind: "swarmRun", swarmRunId: "sr-1" },
  skipped: [],
};

function ready(part0Bytes = Buffer.byteLength(PART_0)) {
  return {
    ...RUNNING,
    status: "ready",
    sessionCount: 4,
    exportedCount: 3,
    skippedCount: 1,
    totalBytes: part0Bytes + Buffer.byteLength(PART_1),
    // Listed out of order: the command downloads in `index` order.
    parts: [
      {
        index: 1,
        url: "https://files.test/exp-1/part-1",
        bytes: Buffer.byteLength(PART_1),
        sessionCount: 1,
        expiresAt: 9,
      },
      {
        index: 0,
        url: "https://files.test/exp-1/part-0",
        bytes: part0Bytes,
        sessionCount: 2,
        expiresAt: 9,
      },
    ],
    readyAt: 5,
    expiresAt: 6,
    skipped: [{ sessionId: "s4", reason: "transcript_unavailable" }],
  };
}

type Captured = {
  method: string;
  path: string;
  query: Record<string, string>;
  body: unknown;
};

/** The API and the part files, answering each export read with the next row. */
function stubFetch(rows: unknown[], onRead?: () => void): Captured[] {
  const requests: Captured[] = [];
  globalThis.fetch = (async (target: unknown, init?: RequestInit) => {
    const url = new URL(String(target));
    const method = init?.method ?? "GET";
    if (url.pathname.endsWith("/projects")) {
      return Response.json({ items: [PROJECT] });
    }
    requests.push({
      method,
      path: url.origin === "https://files.test" ? url.href : url.pathname,
      query: Object.fromEntries(url.searchParams),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (url.href.endsWith("/part-0")) return new Response(PART_0);
    if (url.href.endsWith("/part-1")) return new Response(PART_1);
    if (method === "POST") {
      return Response.json({ ...RUNNING, reused: false }, { status: 202 });
    }
    onRead?.();
    const row = rows.length > 1 ? rows.shift() : rows[0];
    return Response.json(row, {
      status: (row as { status: string }).status === "running" ? 202 : 200,
    });
  }) as typeof fetch;
  return requests;
}

function buildProgram(): Command {
  const program = new Command()
    .name("mcpjam")
    .exitOverride()
    .configureOutput({ writeErr: () => {}, writeOut: () => {} });
  const cloud = program.command("cloud");
  addPlatformOptions(cloud);
  registerSessionsCommands(cloud);
  return program;
}

async function run(args: string[]): Promise<Record<string, unknown>> {
  const { stdout } = await captureProcessOutput(() =>
    buildProgram().parseAsync(
      [
        "cloud",
        "sessions",
        ...args,
        "--project",
        "project-1",
        "--api-key",
        "sk_test",
      ],
      { from: "user" },
    ),
  );
  return JSON.parse(stdout);
}

async function tempDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), "mcpjam-export-"));
}

function cliErrorWith(code: string, pattern: RegExp) {
  return (error: unknown) => {
    assert.ok(error instanceof CliError, String(error));
    assert.equal(error.code, code);
    assert.match(error.message, pattern);
    return true;
  };
}

const realFetch = globalThis.fetch;
const realNow = Date.now;
const dirs: string[] = [];
afterEach(async () => {
  globalThis.fetch = realFetch;
  Date.now = realNow;
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true });
});

test("export polls, then downloads both parts into one file and prints a summary", async () => {
  const requests = stubFetch([RUNNING, ready()]);
  const dir = await tempDir();
  dirs.push(dir);
  const out = path.join(dir, "sessions.jsonl");

  const printed = await run(["export", "--swarm-run", "sr-1", "--out", out]);

  assert.equal(await readFile(out, "utf8"), PART_0 + PART_1);
  assert.deepEqual(printed, {
    exportId: "exp-1",
    path: out,
    sessions: 3,
    bytes: Buffer.byteLength(PART_0 + PART_1),
    parts: 2,
    skipped: [{ sessionId: "s4", reason: "transcript_unavailable" }],
  });
  assert.deepEqual(
    requests.map((request) => `${request.method} ${request.path}`),
    [
      `POST ${EXPORTS}`,
      `GET ${EXPORTS}/exp-1`,
      `GET ${EXPORTS}/exp-1`,
      "GET https://files.test/exp-1/part-0",
      "GET https://files.test/exp-1/part-1",
    ],
  );
  assert.deepEqual(requests[0]!.body, { swarmRunId: "sr-1", waitSeconds: 25 });
  assert.deepEqual(requests[1]!.query, { waitSeconds: "25" });
  // Only the new file is left, and only its owner can read it.
  assert.deepEqual(await readdir(dir), ["sessions.jsonl"]);
  if (process.platform !== "win32") {
    assert.equal((await stat(out)).mode & 0o777, 0o600);
  }
});

test("export refuses to replace a file without --force, before any request", async () => {
  const requests = stubFetch([ready()]);
  const dir = await tempDir();
  dirs.push(dir);
  const out = path.join(dir, "sessions.jsonl");
  await writeFile(out, "keep me\n", "utf8");

  await assert.rejects(
    run(["export", "--session", "s1", "s2", "--out", out]),
    cliErrorWith(
      "USAGE_ERROR",
      /already exists\. Pass --force to replace it\./,
    ),
  );
  assert.equal(requests.length, 0);
  assert.equal(await readFile(out, "utf8"), "keep me\n");

  await run(["export", "--session", "s1", "s2", "--out", out, "--force"]);
  assert.equal(await readFile(out, "utf8"), PART_0 + PART_1);
  assert.deepEqual(requests[0]!.body, {
    sessionIds: ["s1", "s2"],
    waitSeconds: 25,
  });
});

test("a file created at --out during the export is kept without --force", async () => {
  const dir = await tempDir();
  dirs.push(dir);
  const out = path.join(dir, "sessions.jsonl");
  let created = false;
  stubFetch([RUNNING, ready()], () => {
    if (!created) {
      created = true;
      writeFileSync(out, "theirs\n", "utf8");
    }
  });

  await assert.rejects(
    run(["export", "--swarm-run", "sr-1", "--out", out]),
    cliErrorWith("USAGE_ERROR", /was created while the export ran/),
  );
  assert.equal(await readFile(out, "utf8"), "theirs\n");
  assert.deepEqual(await readdir(dir), ["sessions.jsonl"]);
});

test("export needs exactly one selection", async () => {
  const requests = stubFetch([ready()]);
  for (const args of [
    ["export", "--out", "x.jsonl"],
    [
      "export",
      "--swarm-run",
      "sr-1",
      "--eval-run",
      "run-1",
      "--out",
      "x.jsonl",
    ],
  ]) {
    await assert.rejects(
      run(args),
      cliErrorWith("USAGE_ERROR", /Name exactly one of --swarm-run/),
    );
  }
  assert.deepEqual(requests, []);
});

test("a part of the wrong size fails and leaves no file behind", async () => {
  stubFetch([ready(Buffer.byteLength(PART_0) + 5)]);
  const dir = await tempDir();
  dirs.push(dir);
  const out = path.join(dir, "sessions.jsonl");

  await assert.rejects(
    run(["export", "--eval-run", "run-1", "--out", out]),
    cliErrorWith(
      "OPERATIONAL_ERROR",
      /Part 0 of export exp-1 came to \d+ bytes/,
    ),
  );
  assert.deepEqual(await readdir(dir), []);
});

test("export --export stops waiting after 30 minutes and names the export", async () => {
  let now = realNow();
  Date.now = () => now;
  const requests = stubFetch([RUNNING], () => {
    now += 20 * 60_000;
  });
  const dir = await tempDir();
  dirs.push(dir);

  await assert.rejects(
    run(["export", "--export", "exp-1", "--out", path.join(dir, "out.jsonl")]),
    (error: unknown) => {
      assert.ok(error instanceof CliError, String(error));
      assert.match(
        error.message,
        /Export exp-1 is still building after 30 minutes/,
      );
      assert.match(error.message, /--export exp-1/);
      assert.deepEqual(error.details, { exportId: "exp-1" });
      return true;
    },
  );
  // A picked-up export is only read, never requested again.
  assert.ok(requests.every((request) => request.method === "GET"));
  assert.equal(requests.length, 3);
  assert.deepEqual(await readdir(dir), []);
});

test("a failed export reports its reason and writes nothing", async () => {
  const error = {
    code: "export_too_large",
    message: "This export is over 5,000 sessions or 2 GiB.",
  };
  stubFetch([{ ...RUNNING, status: "failed", error, expiresAt: 6 }]);
  const dir = await tempDir();
  dirs.push(dir);

  await assert.rejects(
    run(["export", "--swarm-run", "sr-1", "--out", path.join(dir, "o.jsonl")]),
    (caught: unknown) => {
      assert.ok(caught instanceof CliError, String(caught));
      assert.equal(
        caught.message,
        "Export exp-1 failed. This export is over 5,000 sessions or 2 GiB.",
      );
      assert.deepEqual(caught.details, { exportId: "exp-1", error });
      return true;
    },
  );
  assert.deepEqual(await readdir(dir), []);
});

test("export-status reads the export", async () => {
  const requests = stubFetch([ready()]);
  const printed = await run(["export-status", "exp-1"]);
  assert.equal((printed.sessionExport as { status: string }).status, "ready");
  assert.deepEqual(
    requests.map((request) => `${request.method} ${request.path}`),
    [`GET ${EXPORTS}/exp-1`],
  );
});

test("export --destination writes to the bucket and prints its keys, downloading nothing", async () => {
  const keys = ["mcp/mcpjam/project-1/exp-1/part-00000.jsonl"];
  const inBucket = {
    ...RUNNING,
    status: "ready",
    destinationId: "dest-1",
    manifestKey: "mcp/mcpjam/project-1/exp-1/manifest.json",
    exportedCount: 2,
    totalBytes: 40,
    parts: [{ index: 0, objectKey: keys[0], bytes: 40, sessionCount: 2 }],
    skipped: [{ sessionId: "s3", reason: "private_session" }],
  };
  const requests = stubFetch([inBucket]);

  const printed = await run([
    "export",
    "--swarm-run",
    "sr-1",
    "--destination",
    "dest-1",
  ]);

  assert.deepEqual(printed, {
    exportId: "exp-1",
    destinationId: "dest-1",
    manifestKey: "mcp/mcpjam/project-1/exp-1/manifest.json",
    objectKeys: keys,
    sessions: 2,
    bytes: 40,
    parts: 1,
    skipped: [{ sessionId: "s3", reason: "private_session" }],
  });
  assert.deepEqual(requests[0]!.body, {
    swarmRunId: "sr-1",
    destinationId: "dest-1",
    waitSeconds: 25,
  });
  // API calls are recorded as a pathname; only a download keeps its full URL.
  assert.ok(requests.every((request) => request.path.startsWith("/")));
});

test("export --destination takes no --out, and a download needs one", async () => {
  const requests = stubFetch([ready()]);
  await assert.rejects(
    run([
      "export",
      "--swarm-run",
      "sr-1",
      "--destination",
      "dest-1",
      "--out",
      "x.jsonl",
    ]),
    cliErrorWith("USAGE_ERROR", /without --out or --export/),
  );
  await assert.rejects(
    run(["export", "--swarm-run", "sr-1"]),
    cliErrorWith("USAGE_ERROR", /Pass --out <file>/),
  );
  assert.equal(requests.length, 0);
});
