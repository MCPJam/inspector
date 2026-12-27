/**
 * Opening a Slack or Discord connect link, more than once and in more than one
 * tab. Drives the real routes in one browser. The sign-in pages and the backend
 * are stand-ins; the backend's session rules are copied from its
 * `slackAccountLinks` and `surfaceLinkSessions`.
 */
import { createHash } from "node:crypto";
import { Hono } from "hono";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import slackLink from "../index.js";
import surfaceLink from "../../surface-link/index.js";

vi.mock("../../../utils/logger.js", () => {
  const quiet = () => {};
  return { logger: { info: quiet, warn: quiet, error: quiet, debug: quiet } };
});

type App = "Slack" | "Discord";
type Json = Record<string, unknown>;

const TEN_MINUTES = 10 * 60_000;
const PERSON = { team: "team", user: "person" };
const TOKENS = { Slack: "slk_test", Discord: "dsc_test" };

const server = new Hono();
server.route("/api/slack/link", slackLink);
server.route("/api/surface-link", surfaceLink);

const slackKeys = await generateKeyPair("RS256");
const slackPublicKey = {
  ...(await exportJWK(slackKeys.publicKey)),
  kid: "test",
  alg: "RS256",
};

/** What a case can change about the world outside the routes. */
const world = {
  backendIsDown: false,
  signedInAs: PERSON,
  sessions: new Map<string, Json>(),
  /** The routes catch what a stand-in throws, so a gap in one is kept here. */
  gaps: [] as string[],
};

/** The states each status may move to. Anything else is refused. */
const NEXT_STATUS: Record<string, string[]> = {
  pending_slack: ["slack_verified", "failed"],
  slack_verified: ["slack_verified", "workos_verified", "failed"],
  pending_surface: ["pending_surface", "surface_verified", "failed"],
  surface_verified: ["surface_verified", "workos_verified", "failed"],
  workos_verified: ["workos_verified", "consumed", "failed"],
  failed: ["failed"],
};

function backend(path: string, body: Json): Json {
  const id = String(body.linkSessionId ?? body.sessionId);
  const session = world.sessions.get(id);
  const moveTo = (status: string, changes: Json = {}): Json => {
    if (!session || Number(session.expiresAt) <= Date.now())
      return { ok: false, reason: "expired" };
    if (!NEXT_STATUS[String(session.status)]?.includes(status))
      return { ok: false, reason: "wrong_state" };
    Object.assign(session, changes, { status });
    return { ok: true };
  };
  switch (path) {
    case "/slack/link-sessions/create":
      world.sessions.set(id, {
        ...body,
        status: "pending_slack",
        expiresAt: Date.now() + TEN_MINUTES,
      });
      return { ok: true };
    case "/agent/link-sessions/create":
      world.sessions.set(id, { ...body, status: "pending_surface" });
      return { ok: true };
    case "/slack/link-sessions/get":
    case "/agent/link-sessions/get":
      return { session: session ?? null };
    case "/slack/link-sessions/slack-verified":
      if (
        session?.teamId !== body.verifiedTeamId ||
        session?.slackUserId !== body.verifiedSlackUserId
      ) {
        moveTo("failed");
        return { ok: false, reason: "identity_mismatch" };
      }
      return moveTo("slack_verified");
    case "/slack/link-sessions/workos-verified":
      return moveTo("workos_verified");
    case "/slack/link-sessions/fail":
      return moveTo("failed");
    case "/agent/link-sessions/set-status": {
      const { sessionId: _, status, ...changes } = body;
      return moveTo(String(status), changes);
    }
    case "/slack/link-sessions/consume":
    case "/agent/link-sessions/consume":
      return moveTo("consumed");
    case "/slack/organizations/by-workos-id":
      return { organization: { organizationId: "org", name: "Org" } };
    case "/internal/v1/users/lookup-by-external-id":
      return { userId: "user" };
    // Only fills the project picker on the last page, which copes without it.
    case "/web/delegated-token":
      return {};
  }
  world.gaps.push(path);
  return {};
}

/** Every request the routes send out. A sign-in code is the page's nonce. */
async function outside(input: string | URL, init?: RequestInit) {
  const url = new URL(input);
  const sent = String(init?.body ?? "");
  if (url.host === "backend.test") {
    if (world.backendIsDown) return new Response("down", { status: 503 });
    return Response.json(backend(url.pathname, sent ? JSON.parse(sent) : {}));
  }
  const { team, user } = world.signedInAs;
  switch (url.host + url.pathname) {
    case "slack.com/openid/connect/keys":
      return Response.json({ keys: [slackPublicKey] });
    case "slack.com/api/openid.connect.token": {
      const claims = {
        nonce: new URLSearchParams(sent).get("code"),
        "https://slack.com/team_id": team,
        "https://slack.com/user_id": user,
      };
      const token = new SignJWT(claims)
        .setProtectedHeader({ alg: "RS256", kid: "test" })
        .setIssuer("https://slack.com")
        .setAudience("slack-client");
      return Response.json({
        ok: true,
        id_token: await token.sign(slackKeys.privateKey),
      });
    }
    case "discord.com/api/oauth2/token":
      return Response.json({ access_token: "discord" });
    case "discord.com/api/v10/users/@me":
      return Response.json({ id: user });
    case `discord.com/api/v10/guilds/${PERSON.team}/members/${PERSON.user}`:
      return new Response(null, { status: team === PERSON.team ? 200 : 404 });
    case "signin.test/oauth2/token": {
      const claims = JSON.stringify({ sub: "workos-user", org_id: "org" });
      const body = Buffer.from(claims).toString("base64url");
      return Response.json({ access_token: `header.${body}.signature` });
    }
  }
  world.gaps.push(url.toString());
  return new Response(null, { status: 404 });
}

const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const ENV = {
  CONVEX_HTTP_URL: "https://backend.test",
  MCPJAM_CONVEX_HTTP_URL: "https://backend.test",
  INSPECTOR_SERVICE_TOKEN: "service",
  WORKOS_CLIENT_ID: "environment",
  AUTHKIT_DOMAIN: "signin.test",
  SLACK_LINK_STATE_SECRET: "secret",
  SLACK_LINK_PUBLIC_ORIGIN: "https://mcpjam.test",
  SLACK_CLIENT_ID: "slack-client",
  SLACK_CLIENT_SECRET: "secret",
  SLACK_LINK_WORKOS_CLIENT_ID: "link-client",
  SLACK_LINK_WORKOS_CLIENT_SECRET: "secret",
  MCPJAM_SLACK_SERVICE_TOKEN_HASH: hash(TOKENS.Slack),
  DISCORD_LINK_STATE_SECRET: "secret",
  DISCORD_LINK_PUBLIC_ORIGIN: "https://mcpjam.test",
  DISCORD_CLIENT_ID: "discord-client",
  DISCORD_CLIENT_SECRET: "secret",
  DISCORD_BOT_TOKEN: "bot",
  DISCORD_SERVICE_TOKEN: TOKENS.Discord,
  MCPJAM_DISCORD_SERVICE_TOKEN_HASH: hash(TOKENS.Discord),
};

beforeAll(() => {
  for (const [name, value] of Object.entries(ENV)) vi.stubEnv(name, value);
  vi.stubGlobal("fetch", outside);
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  expect(new Set(world.gaps)).toEqual(new Set());
  world.gaps = [];
});

/** The link the bot posts for one person. */
async function connectLink(app: App): Promise<string> {
  const [path, body] =
    app === "Slack"
      ? ["slack/link", { teamId: PERSON.team, slackUserId: PERSON.user }]
      : [
          "surface-link",
          {
            surfaceKind: "discord",
            surfaceTenantId: PERSON.team,
            surfaceUserId: PERSON.user,
          },
        ];
  const reply = await server.request(`/api/${path}/session`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKENS[app]}` },
    body: JSON.stringify(body),
  });
  return ((await reply.json()) as { url: string }).url;
}

/** One browser. Its tabs share cookies, as real ones do. */
function openBrowser() {
  let cookie = "";
  /** Loads a page. Gives the sign-in page it leads to, or its heading. */
  return async (url: string) => {
    const reply = await server.request(url, { headers: { cookie } });
    const set = reply.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0]!;
    const signIn = reply.headers.get("location");
    const heading = /<h1>(.*?)<\/h1>/.exec(await reply.text())?.[1];
    return { signIn, heading, connected: !!heading?.endsWith("is connected") };
  };
}

/** Where a sign-in page sends the browser once the person has signed in. */
function afterSigningIn(signIn: string): string {
  const asked = new URL(signIn).searchParams;
  const back = new URL(asked.get("redirect_uri")!);
  back.searchParams.set("state", asked.get("state")!);
  back.searchParams.set("code", asked.get("nonce") ?? "code");
  return back.toString();
}

type Moves = { reopens: boolean; usesOlderTabs: boolean };

const NEWEST_WORKS = "the newest tab connects the account";

/** Opens the link and signs in, in whatever order `moves` allows. */
async function useLink(draw: Draw, app: App, moves: Moves) {
  world.sessions.clear();
  world.backendIsDown = false;
  const link = await connectLink(app);
  const load = openBrowser();
  type Tab = { name: string; signIn: string | null };
  const tabs: Tab[] = [];
  let newest: Tab | undefined;
  let connected = false;

  const during = async (outage: boolean, url: string) => {
    world.backendIsDown = outage;
    const page = await load(url);
    world.backendIsDown = false;
    return page;
  };
  const open = async (outage = false) => {
    const page = await during(outage, link);
    const name = `tab ${tabs.length + 1}`;
    draw.note(
      `opens the link in ${name}${outage ? " during an outage" : ""}: ${page.heading ?? "asked to sign in"}`,
    );
    if (page.signIn) {
      newest = { name, signIn: page.signIn };
      tabs.push(newest);
    } else if (!outage) return NEWEST_WORKS;
  };
  const signIn = async (tab: Tab, outage = false) => {
    const page = await during(outage, afterSigningIn(tab.signIn!));
    draw.note(
      `signs in, ${tab.name}${outage ? ", during an outage" : ""}: ${page.heading ?? "asked to sign in to MCPJam"}`,
    );
    tab.signIn = page.signIn;
    connected = page.connected;
    if (tab !== newest)
      return connected ? "an older tab does not connect" : undefined;
    if (page.signIn || connected) return;
    if (!outage) return NEWEST_WORKS;
    // The page said to open the link again.
    newest = undefined;
  };

  let broke = await open();
  for (let step = 0; step < 4 && !broke && !connected; step++) {
    const older = tabs.filter((tab) => tab !== newest && tab.signIn);
    const next = draw.pick([
      null,
      ...(newest ? [() => signIn(newest!)] : []),
      ...(moves.reopens ? [() => open(), () => open(true)] : []),
      ...(moves.reopens && newest ? [() => signIn(newest!, true)] : []),
      ...(moves.usesOlderTabs ? older.map((tab) => () => signIn(tab)) : []),
    ]);
    if (!next) break;
    broke = await next();
  }
  if (tabs.length > 1) draw.saw("opened again");
  if (tabs.length > 1 && moves.usesOlderTabs) draw.saw("older tab open");
  return {
    broke,
    isConnected: () => connected,
    /** Without any more trouble, the person ends up connected. */
    finish: async () => {
      if (!newest) broke = await open();
      while (!broke && !connected) broke = await signIn(newest!);
      return broke;
    },
    openAgain: () => load(link),
  };
}

const checkLink = (app: App, moves: Moves) =>
  checkProperty(
    async (draw) => {
      world.signedInAs = PERSON;
      const { broke, finish, openAgain } = await useLink(draw, app, moves);
      if (broke ?? (await finish())) return broke ?? NEWEST_WORKS;
      if (app === "Discord" && (await openAgain()).signIn)
        return "a used Discord link does not open again";
    },
    { everyCase: true, maxCases: 5_000 },
  );

it("connects a Slack account from the newest tab, after any outages", async () => {
  const report = await checkLink("Slack", {
    reopens: true,
    usesOlderTabs: false,
  });
  expect(report.saw["opened again"]).toBeGreaterThan(0);
}, 30_000);

it("connects a Discord account from a link opened once", async () => {
  await checkLink("Discord", { reopens: false, usesOlderTabs: false });
});

// Expected failures until the fixes land (PP-447). Remove `.fails` with them.
it.fails(
  "connects a Slack account from the newest tab, though an older one is used",
  async () => {
    await checkLink("Slack", { reopens: true, usesOlderTabs: true });
  },
  30_000,
);

it.fails(
  "connects a Discord account from the newest tab, after any outages",
  async () => {
    await checkLink("Discord", { reopens: true, usesOlderTabs: true });
  },
  30_000,
);

it.each(["Slack", "Discord"] as const)(
  "never connects a %s account for someone else",
  async (app) => {
    await checkProperty(
      async (draw) => {
        world.signedInAs = draw.pick([
          { ...PERSON, user: "someone else" },
          { ...PERSON, team: "another team" },
        ]);
        const moves = { reopens: true, usesOlderTabs: true };
        const { isConnected } = await useLink(draw, app, moves);
        if (isConnected()) return "only the person the link is for connects";
      },
      { everyCase: true, maxCases: 5_000 },
    );
  },
  30_000,
);

it.each(["Slack", "Discord"] as const)(
  "refuses a %s link after ten minutes",
  async (app) => {
    world.sessions.clear();
    const link = await connectLink(app);
    vi.advanceTimersByTime(TEN_MINUTES);
    expect((await openBrowser()(link)).signIn).toBeNull();
  },
);

/** The page shown when an outage starts after `done` steps went well. */
async function pageInOutage(app: App, done: number) {
  world.sessions.clear();
  world.signedInAs = PERSON;
  const load = openBrowser();
  let next = await connectLink(app);
  for (let step = 0; step < done; step++)
    next = afterSigningIn((await load(next)).signIn!);
  world.backendIsDown = true;
  const page = await load(next);
  world.backendIsDown = false;
  return page.heading;
}

it("blames an outage, not the link, when a Slack link opens", async () => {
  expect(await pageInOutage("Slack", 0)).toBe("MCPJam is having a moment");
});

// Expected failures until the fix lands (PP-447). Remove `.fails` with it.
it.fails.each([
  ["opening a Discord link", "Discord", 0],
  ["the Slack sign-in", "Slack", 1],
  ["the Discord sign-in", "Discord", 1],
  ["the MCPJam sign-in, from Slack", "Slack", 2],
  ["the MCPJam sign-in, from Discord", "Discord", 2],
] as const)(
  "blames an outage, not the link, during %s",
  async (_, app, done) => {
    expect(await pageInOutage(app, done)).toBe("MCPJam is having a moment");
  },
);
