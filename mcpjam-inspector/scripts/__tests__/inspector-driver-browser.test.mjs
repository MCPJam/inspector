import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openContext } from "../lib/inspector-driver-browser.mjs";

const GUEST_PATH = "/api/web/guest-session";

/** A fixture origin that counts guest mints and answers each with its count. */
async function fixtureOrigin(name, mint) {
  const counts = { POST: 0, GET: 0 };
  const server = createServer((request, response) => {
    if (request.url !== GUEST_PATH) {
      response.writeHead(200, { "content-type": "text/html" });
      response.end("<!doctype html><title>fixture</title>");
      return;
    }
    counts[request.method] = (counts[request.method] ?? 0) + 1;
    mint(request, response, `${name}-${counts[request.method]}`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    counts,
    close: () => server.close(),
  };
}

const answer = (request, response, body) => {
  response.writeHead(200, {
    "content-type": "text/plain",
    "access-control-allow-origin": "*",
  });
  response.end(body);
};

let app;
let other;
let redirecting;

before(async () => {
  app = await fixtureOrigin("app", answer);
  other = await fixtureOrigin("other", answer);
  redirecting = await fixtureOrigin("redirecting", (request, response) => {
    response.writeHead(307, { location: `${other.origin}${GUEST_PATH}` });
    response.end();
  });
});

after(() => {
  for (const fixture of [app, other, redirecting]) fixture?.close();
});

async function contextFor(t, baseUrl) {
  const session = await openContext({ baseUrl, fresh: true });
  t.after(() => session.close());
  return session.context;
}

async function mintTwice(context, origin, method = "POST") {
  const page = await context.newPage();
  await page.goto(`${origin}/`);
  const bodies = await page.evaluate(
    async ({ path, method }) => {
      const out = [];
      for (let i = 0; i < 2; i += 1) {
        out.push(await (await fetch(path, { method })).text());
      }
      return out;
    },
    { path: GUEST_PATH, method },
  );
  await page.close();
  return bodies;
}

test("the guest mint is replayed on the app's origin only", async (t) => {
  const context = await contextFor(t, app.origin);
  assert.deepEqual(await mintTwice(context, app.origin), [
    "app-1",
    "app-1",
  ]);
  assert.equal(app.counts.POST, 1);

  // Another origin with the same path never receives the app's guest.
  assert.deepEqual(await mintTwice(context, other.origin), [
    "other-1",
    "other-2",
  ]);
  assert.equal(other.counts.POST, 2);

  // Only the mint itself is replayed, not other methods on its path.
  assert.deepEqual(await mintTwice(context, app.origin, "GET"), [
    "app-1",
    "app-2",
  ]);
  assert.equal(app.counts.GET, 2);
});

test("a mint that redirects is never cached for replay", async (t) => {
  const context = await contextFor(t, redirecting.origin);
  await mintTwice(context, redirecting.origin);
  assert.equal(redirecting.counts.POST, 2);
});

async function keepsSecretsOut(t, command, reportNames) {
  // The app echoes what was typed in a failing request and a console error.
  const server = createServer((request, response) => {
    const found = request.url === "/";
    response.writeHead(found ? 200 : 404, { "content-type": "text/html" });
    response.end(`<!doctype html><title>fixture</title>
      <main data-testid="app-shell"><input aria-label="URL" /></main>
      <script>
        document.querySelector("input").oninput = (event) => {
          fetch("/connect?to=" + encodeURIComponent(event.target.value));
          console.error("cannot reach " + event.target.value);
        };
      </script>`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const out = mkdtempSync(join(tmpdir(), "inspector-driver-"));
  t.after(() => {
    server.close();
    rmSync(out, { recursive: true, force: true });
  });
  const steps = [
    { goto: "/#token=sekret-token" },
    { fill: "label=URL", value: "http://my-host.test:9/mcp?x=y" },
    { waitFor: "text=never shown" },
  ];
  const { code, stdout } = await new Promise((resolve) => {
    execFile(
      process.execPath,
      [
        join(import.meta.dirname, "..", "inspector-driver.mjs"),
        command,
        JSON.stringify(steps),
        "--base-url",
        `http://127.0.0.1:${server.address().port}`,
        "--step-timeout",
        "1",
        "--out",
        out,
      ],
      (error, stdout) => resolve({ code: error?.code ?? 0, stdout }),
    );
  });
  assert.equal(code, 1, stdout);
  assert.match(stdout, /http-404 .*\[redacted\]/);
  assert.match(stdout, /cannot reach \[redacted\]/);
  const reports = reportNames.map((name) =>
    readFileSync(join(out, name), "utf8"),
  );
  for (const text of [stdout, ...reports]) {
    assert.doesNotMatch(text, /my-host|sekret/);
  }
}

test("a run keeps fill values and goto tokens out of its output and report", (t) =>
  keepsSecretsOut(t, "run", ["run-final.json"]));

test("a record keeps fill values and goto tokens out of its evidence", (t) =>
  keepsSecretsOut(t, "record", [
    "light-final.json",
    "dark-final.json",
    "evidence.json",
    "evidence.md",
  ]));
