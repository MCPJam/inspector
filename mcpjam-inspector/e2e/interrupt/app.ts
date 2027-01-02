/** The real production server, and a page that may only reach it. */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { BrowserContext, Request, WebSocketRoute } from "@playwright/test";
import { serveConvex } from "../visual/app-network";
import { canonical, type Exchange } from "./journal";
import {
  APP_ORIGIN,
  APP_PORT,
  BACKEND_URL,
  BETA,
  fixture,
  SESSION_TOKEN,
} from "./data";
import type { StandIn } from "./stand-in";

const here = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(here, "../..");

export async function startInspector() {
  const home = mkdtempSync(path.join(tmpdir(), "interrupt-home-"));
  const blockedLog = path.join(home, "blocked.log");
  writeFileSync(blockedLog, "");
  let output = "";
  // Nothing from the caller's environment but what Node needs to run, so a
  // developer's secrets and proxies never reach the server under test.
  const child: ChildProcess = spawn(
    process.execPath,
    [
      "--import",
      pathToFileURL(path.join(here, "block-network.mjs")).href,
      "bin/start.js",
      "--no-open",
      "--port",
      String(APP_PORT),
    ],
    {
      cwd: packageRoot,
      env: {
        PATH: process.env.PATH,
        HOME: home,
        NODE_ENV: "production",
        CONVEX_URL: BACKEND_URL,
        VITE_CONVEX_URL: BACKEND_URL,
        CONVEX_HTTP_URL: BACKEND_URL,
        WORKOS_CLIENT_ID: "client_interrupt_fixture",
        MCPJAM_GUEST_AUTHORITY: "backend",
        // Made up: only the local stand-in ever sees it.
        MCPJAM_GUEST_SESSION_SHARED_SECRET: "interrupt-fixture-not-a-secret",
        MCPJAM_SESSION_TOKEN: SESSION_TOKEN,
        MCPJAM_INSPECTOR_SUPPRESS_AUTO_OPEN: "1",
        DO_NOT_TRACK: "1",
        INTERRUPT_BLOCKED_LOG: blockedLog,
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  child.stdout!.on("data", (d) => (output += d));
  child.stderr!.on("data", (d) => (output += d));
  const deadline = Date.now() + 60_000;
  // Polls readiness; there is no event to wait on for another process's port.
  for (;;) {
    if (child.exitCode !== null || Date.now() > deadline)
      throw new Error(`The Inspector did not start:\n${output}`);
    const ready = await fetch(`${APP_ORIGIN}/health`).then(
      (r) => r.ok,
      () => false,
    );
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return {
    output: () => output,
    blocked: () => readFileSync(blockedLog, "utf8").split("\n").filter(Boolean),
    stop: () => {
      if (child.pid) process.kill(-child.pid, "SIGKILL");
    },
  };
}

/** Requests whose path and body are part of a cell's recording. */
const ACTIONS =
  /^\/api\/(mcp|web)\/(connect|tools\/execute|chat-v2|servers\/reconnect)$/;

/** A reply as the page got it: JSON, or the chunks of an event stream. */
function parseReply(text: string): unknown {
  if (text.startsWith("data:"))
    return text
      .split("\n")
      .filter((line) => line.startsWith("data:") && !line.endsWith("[DONE]"))
      .map((line) => JSON.parse(line.slice("data:".length)));
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

type Answer = Pick<Exchange, "status" | "reply">;
const NO_ANSWER: Answer = { status: 0, reply: null };

/** The page gave up on it after a status had arrived. With none, status 0. */
export const ABORTED = "aborted by the page";

const abandoned = (status: number | undefined): Answer =>
  status ? { status, reply: ABORTED } : NO_ANSWER;

async function answerTo(request: Request, failed: boolean): Promise<Answer> {
  const response = await request.response();
  if (!response || failed) return abandoned(response?.status());
  return response.text().then(
    (text) => ({ status: response.status(), reply: parseReply(text) }),
    () => abandoned(response.status()),
  );
}

/** The actions the page sends, each with the answer the page received. */
export function watchActions(context: BrowserContext) {
  const sent: {
    request: string;
    answer: Promise<Answer>;
    status: () => number | undefined;
  }[] = [];
  context.on("request", (request) => {
    const { origin, pathname } = new URL(request.url());
    if (origin !== APP_ORIGIN || request.method() !== "POST") return;
    if (!ACTIONS.test(pathname)) return;
    const failed = new Promise<boolean>((resolve) => {
      context.on("requestfinished", (r) => r === request && resolve(false));
      context.on("requestfailed", (r) => r === request && resolve(true));
    });
    // Noted as it arrives: a reloaded page's request may never be reported
    // finished or failed, and its headers still count.
    let status: number | undefined;
    context.on("response", (r) => {
      if (r.request() === request) status = r.status();
    });
    sent.push({
      status: () => status,
      request: `POST ${pathname} ${JSON.stringify(canonical(request.postDataJSON()))}`,
      answer: failed.then((gaveUp) => answerTo(request, gaveUp)),
    });
  });
  /** Call once the page is done. One still unanswered counts as given up on. */
  return () =>
    Promise.all(
      sent.map(async ({ request, answer, status }) => {
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<Answer>(
          (resolve) =>
            (timer = setTimeout(() => resolve(abandoned(status())), 5_000)),
        );
        const got = await Promise.race([answer, late]);
        clearTimeout(timer);
        return { request, ...got };
      }),
    );
}

/** Why an answer is not a success, or null. Recording refuses failures too. */
export function failure({ status, reply }: Answer): string | null {
  if (status !== 200) return `status ${status}`;
  if (reply === ABORTED) return ABORTED;
  const chunks = Array.isArray(reply) ? reply : [reply];
  const bad = chunks.find((c) => c?.success === false || c?.type === "error");
  return bad ? JSON.stringify(bad) : null;
}

/** Holds the backend's first answers about the second project on demand. */
function holdable(
  socket: WebSocketRoute,
  standIn: StandIn,
): Parameters<typeof serveConvex>[0] {
  let queue = Promise.resolve();
  return {
    send: (data) => socket.send(data),
    close: (options) => socket.close(options),
    onMessage: (handler) =>
      socket.onMessage((data) => {
        queue = queue.then(async () => {
          const text = data.toString();
          if (text.includes("ModifyQuerySet") && text.includes(BETA.id))
            await standIn.wait("switch");
          handler(data);
        });
      }),
  };
}

export async function openApp(context: BrowserContext, standIn: StandIn) {
  const problems: string[] = [];
  await context.addCookies([
    { name: "workos-has-session", value: "1", url: APP_ORIGIN },
  ]);
  await context.addInitScript(
    ({ token, origin }) => {
      if (window.location.origin !== origin) return;
      localStorage.setItem("mcpjam.local-access", token);
      localStorage.setItem("themeMode", "light");
      localStorage.setItem("mcpjam:conformance-spotlight:status", "dismissed");
      for (const key of [
        "mcp-onboarding-state",
        "mcp-first-run-server-choice-state",
      ])
        localStorage.setItem(
          key,
          JSON.stringify({ status: "completed", completedAt: 1, shownAt: 1 }),
        );
    },
    { token: SESSION_TOKEN, origin: APP_ORIGIN },
  );
  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === APP_ORIGIN) {
      // Sign-in is the one call answered in the page: WorkOS is not ours.
      if (url.pathname === "/user_management/authenticate")
        return route.fulfill({
          json: fixture.responses["/user_management/authenticate"],
        });
      return route.continue();
    }
    if (url.origin === BACKEND_URL) problems.push(`Page HTTP: ${url.pathname}`);
    // Fonts, analytics, GitHub stars: refused, and nothing here needs them.
    return route.abort("blockedbyclient");
  });
  await context.routeWebSocket("**/*", (socket) => {
    const url = new URL(socket.url());
    if (url.host === new URL(BACKEND_URL).host)
      return serveConvex(holdable(socket, standIn), problems, fixture);
    if (url.host === `127.0.0.1:${APP_PORT}`)
      return void socket.connectToServer();
    problems.push(`WebSocket: ${url.origin}`);
    socket.close();
  });
  context.on("page", (page) =>
    page.on("pageerror", (error) => problems.push(`Page: ${error.message}`)),
  );
  return problems;
}
