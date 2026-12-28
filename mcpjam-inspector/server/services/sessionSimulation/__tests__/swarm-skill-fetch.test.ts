import { checkProperty, type Property } from "@mcpjam/testing/property";
import { deferred, jsonResponse } from "@mcpjam/testing/unit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { reportAttempt } from "../../swarm-agent.js";
import type { SyntheticHostSessionAdapter } from "../runner.js";
import {
  startJourneyRun,
  type StartJourneyRunOptions,
} from "../swarm-runner.js";

/** A swarm's skills, from the request to the backend up to its conversations. */

type Report = Parameters<typeof reportAttempt>[2];
const seen = vi.hoisted(() => ({
  reports: [] as Report[],
  started: [] as SyntheticHostSessionAdapter[],
}));
vi.mock("../../swarm-agent.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../swarm-agent.js")>()),
  heartbeatJourneyRun: async () => {},
  finalizePendingAttempts: async () => {},
  reportAttempt: async (_url: string, _bearer: string, report: Report) => {
    seen.reports.push(report);
    return { ok: true, applied: true };
  },
}));
vi.mock("../runner.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../runner.js")>()),
  runSyntheticHostSession: async (session: SyntheticHostSessionAdapter) => {
    seen.started.push(session);
    return { outcome: "succeeded" };
  },
}));

type Client = StartJourneyRunOptions["hosts"][number];
type Pin = NonNullable<Client["pinnedSkills"]>[number];
type Asked = { runId: string; contentHash: string };
type Answer = () => Response | Promise<Response>;

const CONVERSATIONS = 2;
const BACKEND = "https://convex.site";
const FILES = "https://files.test/";

const pin = (name: string, more: Partial<Pin> = {}): Pin => ({
  skillId: `id-${name}`,
  name,
  description: "d",
  contentHash: `hash-${name}`,
  sharing: "project",
  ...more,
});
const serve = ({ name, description, contentHash }: Pin, more = {}) =>
  jsonResponse({
    ok: true,
    skill: { name, description, contentHash, content: `# ${name}`, ...more },
  });

const client = (id: string, pinnedSkills: Pin[]): Client => ({
  hostId: "host",
  hostName: "Host",
  hostConfigId: "config",
  modelId: "anthropic/claude-haiku-4.5",
  systemPrompt: "",
  requireToolApproval: false,
  serverIds: [],
  targetId: id,
  environmentRef: { environmentId: id, name: id, revision: 1 },
  pinnedSkills,
});

/** A project no other case has used. */
let projects = 0;
const newProject = () => `project-${(projects += 1)}`;

const launch = (
  hosts: Client[],
  more: Partial<StartJourneyRunOptions> = {},
): Promise<void> =>
  startJourneyRun({
    runId: "run",
    projectId: newProject(),
    hosts,
    personaSnapshot: { personaId: "p", name: "P", role: "tester", notes: "" },
    sessionsPerTarget: CONVERSATIONS,
    maxTurns: 1,
    convexHttpUrl: BACKEND,
    getBearer: async () => "token",
    managerFactory: async () => ({
      manager: {} as never,
      connectedServerIds: [],
      dispose: async () => {},
    }),
    ...more,
  });

let asked: Asked[] = [];
let answer: (asked: Asked) => ReturnType<Answer>;
beforeEach(() => {
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href.startsWith(FILES)) return new Response(url.pathname.slice(1));
    if (!url.pathname.endsWith("/runs/skill")) return jsonResponse({}, 404);
    const request = {
      runId: url.searchParams.get("runId") ?? "",
      contentHash: url.searchParams.get("contentHash") ?? "",
    };
    asked.push(request);
    return answer(request);
  });
  reset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const reset = () => {
  asked = [];
  seen.reports = [];
  seen.started = [];
};

const started = (id: string) =>
  seen.started.filter(({ persist }) => persist.targetId === id).length;
const failures = (id: string) =>
  seen.reports.filter(
    ({ targetId, status }) => targetId === id && status === "failed",
  );

const REFUSALS: Record<string, (skill: Pin) => Response> = {
  "is not found": () => jsonResponse({ error: "not found" }, 404),
  "is refused": () => jsonResponse({ error: "forbidden" }, 403),
  "comes back as another skill": () => serve(pin("other")),
  "comes back empty": () => jsonResponse({ ok: true }),
};

/**
 * A client runs with every skill it was launched with, or not at all.
 * `says` also checks what its conversations record.
 */
const everySkillOrNone =
  (says?: (lost: Pin[], failed: Report) => string | undefined): Property =>
  async (draw) => {
    reset();
    const lost = new Map<string, Pin>();
    const answers = new Map<string, Answer>();
    const clients = Array.from({ length: 1 + draw.choice(2) }, (_, at) => {
      const id = `client-${at}`;
      const skills = Array.from({ length: 1 + draw.choice(2) }, (_, n) => {
        const skill = pin(`skill-${at}-${n}`);
        const how = draw.pick([
          ...Array<string>(6).fill("arrives"),
          ...Object.keys(REFUSALS),
        ]);
        draw.note(`${id}: ${skill.name} ${how}`);
        const refuse = REFUSALS[how];
        if (refuse) lost.set(skill.name, skill);
        answers.set(skill.contentHash, () =>
          refuse ? refuse(skill) : serve(skill),
        );
        return skill;
      });
      return { id, skills };
    });
    answer = ({ contentHash }) => answers.get(contentHash)!();

    await launch(clients.map(({ id, skills }) => client(id, skills)));

    for (const { id, skills } of clients) {
      const missing = skills.filter(({ name }) => lost.has(name));
      draw.saw(missing.length ? "a client lost a skill" : "a client ran");
      const [run, failed] = missing.length
        ? [0, CONVERSATIONS]
        : [CONVERSATIONS, 0];
      if (started(id) !== run) return `${id} ran ${started(id)}, not ${run}`;
      if (failures(id).length !== failed)
        return `${id} closed ${failures(id).length} as failed, not ${failed}`;
      for (const failure of failures(id)) {
        const wrong = says?.(missing, failure);
        if (wrong) return wrong;
      }
    }
  };
const SEARCH = { runs: 150, seed: 447 };

it("runs a client with all of its skills or not at all, and never stops the others", async () => {
  const { saw } = await checkProperty(everySkillOrNone(), SEARCH);
  expect(saw["a client lost a skill"]).toBeGreaterThan(50);
  expect(saw["a client ran"]).toBeGreaterThan(50);
});

/** The page shows a stored message as written only beside this code. */
const saysWhichSkill = (
  lost: Pin[],
  { errorCode, errorMessage }: Report,
): string | undefined =>
  errorCode === "prerequisites_unavailable" &&
  lost.some(
    ({ name }) =>
      errorMessage ===
      `Couldn't get the skill "${name}", so this client didn't run. Select Run again to retry.`,
  )
    ? undefined
    : `recorded ${errorCode}: ${errorMessage ?? "no message"}`;

// PP-447: no message is recorded, so the page can't say which skill was lost.
it.fails("records which skill it couldn't get", async () => {
  await checkProperty(everySkillOrNone(saysWhichSkill), SEARCH);
});

/** Run B gets the skill, whatever happened to run A's request. */
async function secondRun(starts: "at the same time" | "afterwards") {
  const skill = pin("shared");
  const refusal = deferred<Response>();
  const bAsks = deferred();
  answer = ({ runId }) => {
    if (runId === "A") return refusal.promise;
    bAsks.resolve();
    return serve(skill);
  };
  const projectId = newProject();
  const run = (runId: string) =>
    launch([client(runId, [skill])], { runId, projectId });

  const a = run("A");
  await vi.waitFor(() => expect(asked).toHaveLength(1));
  const refuse = () => refusal.resolve(jsonResponse({}, 404));
  if (starts === "afterwards") {
    refuse();
    await a;
  }
  const b = run("B");
  // Hold A's refusal until B asks for itself, or clearly isn't going to.
  const longEnough = new Promise((resolve) => setTimeout(resolve, 1_000));
  await Promise.race([bAsks.promise, longEnough]);
  refuse();
  await Promise.all([a, b]);
  return { a: started("A"), b: started("B") };
}
const ONLY_B = { a: 0, b: CONVERSATIONS };

it("lets a run fetch a skill after another run was refused it", async () => {
  expect(await secondRun("afterwards")).toEqual(ONLY_B);
});

// PP-447: both runs wait on one request, so B fails without asking.
it.fails(
  "lets a run fetch a skill while another run is refused it",
  async () => {
    expect(await secondRun("at the same time")).toEqual(ONLY_B);
  },
);

/**
 * A client never runs a plugin's skill with another plugin's files.
 * The backend answers as it does today: with the first skill that has the
 * SKILL.md it was asked for.
 */
async function filesByPlugin(sameSkillMd: boolean) {
  const plugins = ["acme", "globex"];
  const pins = plugins.map((plugin) =>
    pin("summarize", {
      skillId: `id-${plugin}`,
      contentHash: sameSkillMd ? "same" : `hash-${plugin}`,
      aggregateHash: `files-${plugin}`,
      modelRef: `${plugin}/summarize`,
      channels: ["plugin"],
    }),
  );
  answer = ({ contentHash }) => {
    const at = pins.findIndex((skill) => skill.contentHash === contentHash);
    const file = { path: "run.sh", contentHash: "f", size: 4 };
    return serve(pins[at]!, {
      aggregateHash: pins[at]!.aggregateHash,
      files: [{ ...file, url: `${FILES}${plugins[at]}` }],
    });
  };
  await launch([
    {
      ...client("both", pins),
      pluginVersions: plugins.map((name) => ({
        pluginId: `id-${name}`,
        pluginVersionId: `version-${name}`,
        name,
      })),
    },
  ]);
  const skills = seen.started[0]?.runtime.pinnedSkillSource?.set.pluginSkills;
  if (!skills) return "did not run";
  return Promise.all(
    skills.map(async ({ ref, files }) => [
      ref,
      new TextDecoder().decode(await files?.[0]?.read()),
    ]),
  );
}
const OWN_FILES = [
  ["acme/summarize", "acme"],
  ["globex/summarize", "globex"],
];

it("gives two plugins' skills their own files when their SKILL.md differs", async () => {
  expect(await filesByPlugin(false)).toEqual(OWN_FILES);
});

// PP-447: only SKILL.md is compared, so globex's skill runs acme's file. This
// asks for the Inspector's half; both skills run once the backend compares files.
it.fails(
  "never runs a plugin's skill with another plugin's files",
  async () => {
    expect([OWN_FILES, "did not run"]).toContainEqual(
      await filesByPlugin(true),
    );
  },
);

/** Assumed: a passing fault gets two more tries, a refusal none. */
const FAULTS: Record<string, Answer> = {
  "server error": () => jsonResponse({}, 503),
  "network error": () => Promise.reject(new TypeError("fetch failed")),
};
const tries = async (fault: Answer, faults: number) => {
  vi.useFakeTimers();
  answer = () => (asked.length > faults ? serve(pin("s")) : fault());
  const run = launch([client("c", [pin("s")])]);
  await vi.advanceTimersByTimeAsync(5_000);
  await run;
  return { tries: asked.length, ran: started("c") };
};

it.each(Object.keys(FAULTS))(
  "tries a skill three times after a %s",
  async (name) => {
    const fault = FAULTS[name]!;
    for (const faults of [1, 2]) {
      reset();
      expect(await tries(fault, faults)).toEqual({
        tries: faults + 1,
        ran: CONVERSATIONS,
      });
    }
    reset();
    expect(await tries(fault, 3)).toEqual({ tries: 3, ran: 0 });
  },
);

it.each(Object.keys(REFUSALS))(
  "asks once for a skill that %s",
  async (name) => {
    expect(await tries(() => REFUSALS[name]!(pin("s")), 1)).toEqual({
      tries: 1,
      ran: 0,
    });
  },
);

/** Assumed: a stopped run asks for no more skills and starts nothing. */
async function afterStop(first: "still waiting" | "about to try again") {
  vi.useFakeTimers();
  const stop = new AbortController();
  const reply = deferred<Response>();
  answer = () => reply.promise;
  const run = launch([client("c", [pin("one"), pin("two")])], {
    abortSignal: stop.signal,
  });
  await vi.waitFor(() => expect(asked).toHaveLength(1));
  if (first === "about to try again") {
    reply.resolve(jsonResponse({}, 503));
    await vi.advanceTimersByTimeAsync(100);
  }
  stop.abort();
  reply.resolve(serve(pin("one")));
  await vi.advanceTimersByTimeAsync(5_000);
  await run;
  return { asked: asked.length, ran: started("c") };
}
const NOTHING_MORE = { asked: 1, ran: 0 };

it("asks for no more skills when a run is stopped during a request", async () => {
  expect(await afterStop("still waiting")).toEqual(NOTHING_MORE);
});

// PP-447: the next try is already set, and Stop doesn't call it off.
it.fails(
  "asks for no more skills when a run is stopped between tries",
  async () => {
    expect(await afterStop("about to try again")).toEqual(NOTHING_MORE);
  },
);
