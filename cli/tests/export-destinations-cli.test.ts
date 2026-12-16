/**
 * `mcpjam cloud export-destinations`.
 *
 * What these pin: credentials come from `--credentials-file` or
 * `--credentials-env` and go in the request body; nothing prints them, a bad
 * file is refused without quoting it, and no flag takes a credential value.
 * The other verbs reach the routes the API documents, and `test` exits 1 when
 * the write did not land.
 */
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";
import { Command } from "commander";
import { registerExportDestinationsCommands } from "../src/commands/export-destinations.js";
import { CliError } from "../src/lib/output.js";
import { addPlatformOptions } from "../src/lib/platform-command.js";
import { captureProcessOutput } from "./support/cli-run.js";

const ORG = "org-1";
const BASE = `/api/v1/organizations/${ORG}/export-destinations`;
const SECRET = "test-secret-never-printed";
const ENV_NAME = "MCPJAM_TEST_EXPORT_CREDENTIALS";

const DESTINATION = {
  id: "dest-1",
  organizationId: ORG,
  name: "Lake",
  provider: "s3",
  bucket: "example-bucket",
  region: "us-east-1",
  endpoint: null,
  accountName: null,
  container: null,
  prefix: null,
  credentialHint: "access key ending 1234",
  enabled: true,
  lastTest: null,
  createdAt: 1,
  updatedAt: 2,
};

type Captured = { method: string; path: string; body: unknown };

function stubFetch(testResult = { ok: true, message: "Wrote it." }) {
  const requests: Captured[] = [];
  globalThis.fetch = (async (target: unknown, init?: RequestInit) => {
    const url = new URL(String(target));
    const method = init?.method ?? "GET";
    requests.push({
      method,
      path: url.pathname,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (url.pathname.endsWith("/test")) {
      return Response.json({ id: "dest-1", ...testResult });
    }
    if (method === "DELETE")
      return Response.json({ id: "dest-1", deleted: true });
    if (url.pathname === BASE && method === "GET") {
      return Response.json({ items: [DESTINATION] });
    }
    return Response.json(DESTINATION, {
      status: method === "POST" ? 201 : 200,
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
  registerExportDestinationsCommands(cloud);
  return program;
}

async function run(args: string[]) {
  const output = await captureProcessOutput(() =>
    buildProgram().parseAsync(
      [
        "cloud",
        "export-destinations",
        ...args,
        "--org",
        ORG,
        "--api-key",
        "sk_test",
      ],
      { from: "user" },
    ),
  );
  return { ...output, printed: JSON.parse(output.stdout) as unknown };
}

async function credentialsFile(contents: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "mcpjam-export-dest-"));
  dirs.push(dir);
  const file = path.join(dir, "credentials.json");
  await writeFile(file, contents, "utf8");
  return file;
}

function usageErrorMatching(pattern: RegExp) {
  return (error: unknown) => {
    assert.ok(error instanceof CliError, String(error));
    assert.equal(error.code, "USAGE_ERROR");
    assert.match(error.message, pattern);
    assert.doesNotMatch(error.message, new RegExp(SECRET));
    return true;
  };
}

const CREATE = ["create", "--name", "Lake", "--provider", "s3"];
const BUCKET = ["--bucket", "example-bucket", "--region", "us-east-1"];
const KEYS = JSON.stringify({
  accessKeyId: "AKIAEXAMPLE1234",
  secretAccessKey: SECRET,
});

const realFetch = globalThis.fetch;
const dirs: string[] = [];
afterEach(async () => {
  globalThis.fetch = realFetch;
  delete process.env[ENV_NAME];
  process.exitCode = undefined;
  for (const dir of dirs.splice(0))
    await rm(dir, { recursive: true, force: true });
});

test("create reads the credentials from a file and never prints them", async () => {
  const requests = stubFetch();
  const file = await credentialsFile(`${KEYS}\n`);
  const { stdout, stderr, printed } = await run([
    ...CREATE,
    ...BUCKET,
    "--credentials-file",
    file,
  ]);

  assert.deepEqual(requests, [
    {
      method: "POST",
      path: BASE,
      body: {
        name: "Lake",
        provider: "s3",
        bucket: "example-bucket",
        region: "us-east-1",
        credentials: {
          accessKeyId: "AKIAEXAMPLE1234",
          secretAccessKey: SECRET,
        },
      },
    },
  ]);
  assert.deepEqual(printed, DESTINATION);
  assert.doesNotMatch(stdout + stderr, new RegExp(SECRET));
});

test("create reads the credentials from an environment variable", async () => {
  const requests = stubFetch();
  process.env[ENV_NAME] = KEYS;
  await run([
    ...CREATE,
    ...BUCKET,
    "--credentials-env",
    ENV_NAME,
    "--disabled",
  ]);
  assert.deepEqual(requests[0]!.body, {
    name: "Lake",
    provider: "s3",
    bucket: "example-bucket",
    region: "us-east-1",
    credentials: { accessKeyId: "AKIAEXAMPLE1234", secretAccessKey: SECRET },
    enabled: false,
  });
});

test("create refuses missing, unreadable or malformed credentials without quoting them", async () => {
  const requests = stubFetch();
  await assert.rejects(
    run([...CREATE, ...BUCKET]),
    usageErrorMatching(/--credentials-file or --credentials-env/),
  );
  await assert.rejects(
    run([
      ...CREATE,
      "--credentials-file",
      path.join(os.tmpdir(), "missing-credentials.json"),
    ]),
    usageErrorMatching(/Could not read/),
  );
  await assert.rejects(
    run([
      ...CREATE,
      "--credentials-file",
      await credentialsFile(`{"secretAccessKey": "${SECRET}"`),
    ]),
    usageErrorMatching(/is not valid JSON/),
  );
  await assert.rejects(
    run([
      ...CREATE,
      "--credentials-file",
      await credentialsFile(`{"password": "${SECRET}"}`),
    ]),
    usageErrorMatching(
      /may hold only accessKeyId, secretAccessKey and sasToken/,
    ),
  );
  await assert.rejects(
    run([...CREATE, "--credentials-env", ENV_NAME]),
    usageErrorMatching(new RegExp(`Set ${ENV_NAME}`)),
  );
  await assert.rejects(
    run([...CREATE, "--credentials-file", "x", "--credentials-env", ENV_NAME]),
    usageErrorMatching(/not both/),
  );
  assert.deepEqual(requests, []);
});

test("no flag takes a credential value", async () => {
  const requests = stubFetch();
  await assert.rejects(
    run([...CREATE, ...BUCKET, "--secret-access-key", SECRET]),
    (error: unknown) => {
      assert.match(String((error as { code?: unknown }).code), /unknownOption/);
      return true;
    },
  );
  assert.deepEqual(requests, []);
});

test("update switches a destination off, and needs something to change", async () => {
  const requests = stubFetch();
  await run(["update", "--destination", "dest-1", "--disable"]);
  assert.deepEqual(requests, [
    { method: "PATCH", path: `${BASE}/dest-1`, body: { enabled: false } },
  ]);
  await assert.rejects(
    run(["update", "--destination", "dest-1"]),
    usageErrorMatching(/Nothing to change/),
  );
});

test("list, get and delete reach their routes", async () => {
  const requests = stubFetch();
  assert.deepEqual((await run(["list"])).printed, { items: [DESTINATION] });
  await run(["get", "--destination", "dest-1"]);
  assert.deepEqual((await run(["delete", "--destination", "dest-1"])).printed, {
    id: "dest-1",
    deleted: true,
  });
  assert.deepEqual(
    requests.map((request) => `${request.method} ${request.path}`),
    [`GET ${BASE}`, `GET ${BASE}/dest-1`, `DELETE ${BASE}/dest-1`],
  );
});

test("test prints what the bucket said and exits 1 when the write did not land", async () => {
  stubFetch({ ok: false, message: "AccessDenied" });
  const { printed } = await run(["test", "--destination", "dest-1"]);
  assert.deepEqual(printed, {
    id: "dest-1",
    ok: false,
    message: "AccessDenied",
  });
  assert.equal(process.exitCode, 1);
});
