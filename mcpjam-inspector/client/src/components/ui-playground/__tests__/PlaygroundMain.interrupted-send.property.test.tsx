/**
 * A Playground send waits on the server more than once, and the user can switch
 * project or disconnect while it does. Drives the real PlaygroundMain, chat
 * session hook and app reducer, holds every server reply until the case releases
 * it, and reads the request the chat transport would post.
 *
 * An order is one send (composer or starter chip, on either of two connections)
 * among: a switch to the other project and one back, before or after the send,
 * one disconnect of either connection, and each reply landing or failing. It
 * ends once the send is made and no reply is held.
 */
import { useEffect, useReducer } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { deferred } from "@mcpjam/testing/unit";
import type { AppState, ServerWithName } from "@/state/app-types";
import { appReducer } from "@/state/app-reducer";
import { createPlaygroundTools } from "@/components/playground-tools/playground-tools-handle";
import { PLAYGROUND_TOOL_VIEWS } from "@/components/playground-tools/tool-views";
import { PlaygroundMain } from "../PlaygroundMain";

type Transport = {
  sendMessages: (request: object) => Promise<unknown>;
};

const world = vi.hoisted(() => ({
  app: undefined as unknown,
  transport: undefined as undefined | { body?: () => unknown },
  sent: [] as unknown[],
  toasts: [] as string[],
  /** The thread the chat shows, and how often its messages were replaced. */
  chatId: "",
  rewrites: 0,
  serverIds: undefined as undefined | ((names: string[]) => Promise<unknown>),
}));

vi.mock("@/state/app-state-context", () => ({
  useSharedAppState: () => world.app,
  useOptionalSharedAppState: () => world.app,
}));
vi.mock("@/state/server-actions-context", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useServerActionsOptional: () => ({
    ensureHostedServerIdsForNames: (names: string[]) => world.serverIds!(names),
  }),
}));
// Each project has saved servers of the same names under its own ids.
vi.mock("@/hooks/useViews", () => {
  const saved = new Map<string, unknown>();
  return {
    useProjectServers: ({ projectId }: { projectId: string | null }) => {
      const key = String(projectId);
      if (!saved.has(key)) {
        const servers = ["alpha", "beta"].map((name) => ({
          _id: `${key}-${name}`,
          name,
        }));
        saved.set(key, {
          serversByName: new Map(servers.map((s) => [s.name, s._id])),
          serversById: new Map(servers.map((s) => [s._id, s.name])),
        });
      }
      return saved.get(key);
    },
  };
});
vi.mock("sonner", () => {
  const say = (text: unknown) => void world.toasts.push(String(text));
  return {
    toast: Object.assign(say, {
      error: say,
      info: say,
      success: say,
      warning: say,
      dismiss: () => {},
    }),
  };
});
// The AI SDK posts through the transport it was given, and the hook's transport
// hands each request to the one built for the latest render.
vi.mock("@ai-sdk/react", () => ({
  useChat: ({ id, transport }: { id: string; transport: Transport }) => {
    world.chatId = id;
    return {
      messages: [],
      sendMessage: async () => {
        await transport.sendMessages({ chatId: "chat", messages: [] });
      },
      stop: () => {},
      status: "ready",
      error: undefined,
      setMessages: () => void (world.rewrites += 1),
      addToolApprovalResponse: () => {},
    };
  },
}));
vi.mock("ai", async (importOriginal) => {
  let ids = 0;
  return {
    ...(await importOriginal<object>()),
    generateId: () => `thread-${++ids}`,
    DefaultChatTransport: class {
      private options: { body: () => unknown };
      constructor(options: { body: () => unknown }) {
        this.options = options;
        world.transport = options;
      }
      async sendMessages() {
        world.sent.push(this.options.body());
        return new ReadableStream({ start: (stream) => stream.close() });
      }
    },
  };
});
vi.mock("convex/react", async () =>
  (await import("@/test/mocks/convex-use-queries")).withUseQueries({
    useConvex: () => ({ mutation: async () => ({}), query: async () => null }),
    useConvexAuth: () => ({ isAuthenticated: false, isLoading: false }),
    useQuery: () => undefined,
    useMutation: () => async () => {},
    useAction: () => async () => ({}),
  }),
);
vi.mock("@workos-inc/authkit-react", () => {
  const auth = {
    user: { id: "made-up-user" },
    isLoading: false,
    getAccessToken: async () => "made-up-token",
    signUp: () => {},
  };
  return { useAuth: () => auth };
});
vi.mock("posthog-js/react", () => ({
  usePostHog: () => ({ capture: () => {} }),
  useFeatureFlagEnabled: () => false,
}));
vi.mock("@/lib/analytics", () => ({ track: () => {} }));
vi.mock("@/stores/preferences/preferences-provider", () => {
  const state = {
    autoConnectServersEnabled: false,
    themeMode: "light",
    themePreset: "soft-pop",
    hostStyle: "claude",
    setThemeMode: () => {},
    setHostStyle: () => {},
  };
  return {
    usePreferencesStore: (pick?: (value: typeof state) => unknown) =>
      pick ? pick(state) : state,
  };
});
vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => true,
}));
vi.mock("@/components/chat-v2/shared/chat-helpers", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  STARTER_PROMPTS: [{ label: "Starter chip", text: "Starter chip prompt" }],
}));
vi.mock("@/components/chat-v2/chat-input", () => ({
  ChatInput: (props: {
    value: string;
    onChange: (value: string) => void;
    onSubmit: (event: { preventDefault: () => void }) => void;
  }) => (
    <form aria-label="composer" onSubmit={props.onSubmit}>
      <input
        aria-label="prompt"
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </form>
  ),
}));

const PROJECTS = ["first", "second"] as const;
const CONNECTIONS = ["alpha", "beta"] as const;

const server = (project: string, name: string): ServerWithName => ({
  name,
  config: { url: `https://${project}-${name}.example/mcp` },
  lastConnectionTime: new Date(0),
  connectionStatus: "connected",
  retryCount: 0,
  enabled: true,
});

function initialState(): AppState {
  const servers = (id: string) =>
    Object.fromEntries(CONNECTIONS.map((name) => [name, server(id, name)]));
  const project = (id: string) => ({
    id,
    name: id,
    sharedProjectId: id,
    servers: servers(id),
    createdAt: new Date(0),
    updatedAt: new Date(0),
    isDefault: id === "first",
  });
  return {
    projects: Object.fromEntries(PROJECTS.map((id) => [id, project(id)])),
    activeProjectId: "first",
    servers: servers("first"),
    selectedServer: "alpha",
    selectedMultipleServers: [],
    isMultiSelectMode: false,
  };
}

const settle = (work: () => void = () => {}) =>
  act(async () => {
    work();
    for (let turn = 0; turn < 3; turn++)
      await new Promise((resolve) => setImmediate(resolve));
  });

const PROMPTS = { composer: "typed prompt", starter: "Starter chip prompt" };
// The notices late replies are known to raise (use-chat-session.ts).
const TARGET_CHANGED =
  "The chat target changed while this message was being prepared. Send it again to run it against the current selection.";
const CHAT_CHANGED =
  "The chat changed while this message was being prepared. Send it again to run it in the current thread.";
const knownNotices = (connection: string): Record<string, string[]> => ({
  "server ids reply lands": [TARGET_CHANGED, CHAT_CHANGED],
  "server ids reply fails": ["no server ids"],
  "connection reply fails": [`Couldn't connect to ${connection}.`],
});
const devtools = createPlaygroundTools("playground", PLAYGROUND_TOOL_VIEWS);

/** What the chat would post. Only these fields say where a turn lands. */
type Request = {
  projectId: string;
  chatSessionId: string;
  selectedServerIds: string[];
  selectedServerNames: string[];
};

type Held = {
  what: string;
  /** What the app learns, and renders, before the waiting send resumes. */
  learn?: (works: boolean) => void;
  land: (works: boolean) => void;
};

/** The Playground over the real reducer, against a server that holds replies. */
function open(connection: string) {
  localStorage.clear();
  sessionStorage.clear();
  world.sent.length = 0;
  world.toasts.length = 0;
  const waiting: Held[] = [];
  const hold = <T,>(
    what: string,
    works: () => T,
    fails: () => T,
    learn?: Held["learn"],
  ) => {
    const reply = deferred<T>();
    waiting.push({
      what,
      learn,
      land: (ok) => {
        try {
          reply.resolve(ok ? works() : fails());
        } catch (error) {
          reply.reject(error);
        }
      },
    });
    return reply.promise;
  };
  let dispatch!: (action: Parameters<typeof appReducer>[1]) => void;
  const state = () => world.app as AppState;
  world.serverIds = (names) => {
    const project = state().activeProjectId;
    return hold<unknown>(
      "server ids",
      () =>
        names.map((name) => ({
          serverId: `${project}-${name}`,
          serverName: name,
        })),
      () => {
        throw new Error("no server ids");
      },
    );
  };
  const ensureServersReady = (names: string[]) => {
    const project = state().activeProjectId;
    const result = (ready: string[], failed: string[]) => ({
      readyServerNames: ready,
      failedServerNames: failed,
      missingServerNames: [],
      reauthServerNames: [],
    });
    return hold(
      "connection",
      () => result(names, []),
      () => result([], names),
      (ok) => {
        if (!ok || state().activeProjectId !== project) return;
        const { config } = server(project, names[0]!);
        dispatch({ type: "CONNECT_SUCCESS", name: names[0]!, config });
      },
    );
  };
  function App() {
    const [app, send] = useReducer(appReducer, undefined, initialState);
    dispatch = send;
    world.app = app;
    return (
      <PlaygroundMain
        serverName={connection}
        activeProjectId={app.activeProjectId}
        pendingExecution={null}
        onExecutionInjected={() => {}}
        devtools={devtools}
        ensureServersReady={ensureServersReady}
      />
    );
  }
  render(<App />);
  return {
    waiting,
    state,
    dispatch: (a: Parameters<typeof dispatch>[0]) => dispatch(a),
  };
}

const composer = () => screen.getByLabelText<HTMLInputElement>("prompt");
const thread = () => (world.transport!.body!() as Request).chatSessionId;

type Sent = {
  entry: keyof typeof PROMPTS;
  project: string;
  thread: string;
  switched: boolean;
  /** Its own connection was disconnected. */
  cut: boolean;
  allWorked: boolean;
};
/** What one reply that completed after a switch did to the open project. */
type Late = {
  reply: string;
  wrote: string | undefined;
  movedThread: boolean;
  rewroteMessages: boolean;
  notices: string[];
};

/** One order of events. `judge` names the rule it broke, if any. */
async function runOrder(
  draw: Draw,
  judge: (seen: {
    send: Sent;
    connection: string;
    requests: Request[];
    late: Late[];
    composer: string;
  }) => string | undefined,
) {
  const connection = draw.pick(CONNECTIONS);
  const entry = draw.pick(["composer", "starter"] as const);
  draw.note(`${entry} send on ${connection}`);
  const app = open(connection);
  try {
    await settle();
    let send: Sent | undefined;
    let switches = 0;
    let disconnected = false;
    const late: Late[] = [];
    while (!send || app.waiting.length > 0) {
      const steps: (() => Promise<void>)[] = [];
      for (const reply of app.waiting) {
        for (const works of [true, false]) {
          steps.push(async () => {
            const label = `${reply.what} reply ${works ? "lands" : "fails"}`;
            draw.note(label);
            const before = {
              text: composer().value,
              toasts: world.toasts.length,
              chatId: world.chatId,
              rewrites: world.rewrites,
            };
            app.waiting.splice(app.waiting.indexOf(reply), 1);
            if (!works) send!.allWorked = false;
            await settle(() => reply.learn?.(works));
            await settle(() => reply.land(works));
            if (send!.switched) {
              draw.saw("completion after a switch");
              const { value } = composer();
              late.push({
                reply: label,
                wrote: value === before.text ? undefined : value,
                movedThread: world.chatId !== before.chatId,
                rewroteMessages: world.rewrites !== before.rewrites,
                notices: world.toasts.slice(before.toasts),
              });
            }
          });
        }
      }
      if (!send) {
        steps.push(async () => {
          draw.note("send");
          send = {
            entry,
            project: app.state().activeProjectId,
            thread: thread(),
            switched: false,
            cut: false,
            allWorked: true,
          };
          if (entry === "starter") {
            await settle(
              () =>
                void fireEvent.click(
                  screen.getByRole("button", { name: "Starter chip" }),
                ),
            );
          } else {
            await settle(
              () =>
                void fireEvent.change(composer(), {
                  target: { value: PROMPTS.composer },
                }),
            );
            await settle(
              () => void fireEvent.submit(screen.getByLabelText("composer")),
            );
          }
        });
      }
      // Away to the other project, then back.
      if (switches < 2) {
        const to = PROJECTS[(switches + 1) % 2]!;
        steps.push(async () => {
          draw.note(`switch to ${to}`);
          switches += 1;
          if (send) send.switched = true;
          await settle(() =>
            app.dispatch({ type: "SWITCH_PROJECT", projectId: to }),
          );
        });
      }
      if (!disconnected) {
        for (const name of CONNECTIONS) {
          steps.push(async () => {
            draw.note(`disconnect ${name}`);
            disconnected = true;
            if (send && name === connection) send.cut = true;
            await settle(() => app.dispatch({ type: "DISCONNECT", name }));
          });
        }
      }
      await draw.pick(steps)();
    }
    return judge({
      send,
      connection,
      requests: world.sent as Request[],
      late,
      composer: composer().value,
    });
  } finally {
    cleanup();
  }
}

const everyOrder = {
  everyCase: true,
  maxCases: 20_000,
  shrinkBudget: 200,
} as const;

beforeEach(() => {
  // The send waits a frame after a server connects.
  vi.stubGlobal("requestAnimationFrame", (run: () => void) =>
    setImmediate(run),
  );
  // Thousands of renders log. Spies would keep every argument alive.
  const quiet = () => {};
  vi.stubGlobal("console", {
    ...console,
    log: quiet,
    info: quiet,
    warn: quiet,
    error: quiet,
    debug: quiet,
  });
});

it("lands an interrupted send only where it was sent from, in every order", async () => {
  const report = await checkProperty(
    (draw) =>
      runOrder(draw, ({ send, connection, requests, late, composer }) => {
        if (requests.length > 1) return "a prompt is sent at most once";
        const [request] = requests;
        if (request) {
          if (send.switched) return "nothing is sent after a switch";
          if (request.projectId !== send.project)
            return "a turn reaches the project it was sent from";
          if (request.chatSessionId !== send.thread)
            return "a turn reaches the thread it was sent from";
          const ids = request.selectedServerIds.join();
          if (
            ids !==
            request.selectedServerNames
              .map((n) => `${send.project}-${n}`)
              .join()
          )
            return "a turn carries only its own project's servers";
          if (request.selectedServerNames.join() !== connection)
            return "a turn reaches the connection it was sent from";
          draw.saw(`arrived through ${connection} in ${send.project}`);
        }
        if (!send.switched && !send.cut && send.allWorked && !request)
          return "an uninterrupted send arrives";
        if (!send.switched && !request) {
          draw.saw(`dropped while the user stayed, ${send.entry}`);
          if (composer !== PROMPTS[send.entry])
            return "a prompt dropped while the user stayed is in the composer";
        }
        // Only known bugs are excused, each by exactly what it does: see the
        // failing rules below. Their fixes drop these excuses.
        const known = knownNotices(connection);
        for (const completion of late) {
          const { reply, wrote, notices } = completion;
          if (completion.movedThread)
            return "a late completion leaves the thread as it was";
          if (completion.rewroteMessages)
            return "a late completion leaves the messages as they were";
          if (wrote !== undefined) {
            if (send.entry !== "starter" || wrote !== PROMPTS.starter)
              return "a late completion leaves the composer as it was";
            draw.saw("bug: late reply wrote the starter prompt");
          }
          for (const notice of notices) {
            if (!known[reply]?.includes(notice))
              return "a late completion raises no notice";
            draw.saw(`bug: ${reply}: ${notice.split(/[.:]/)[0]}`);
          }
        }
      }),
    everyOrder,
  );
  process.stdout.write(
    `orders: ${report.cases} ${JSON.stringify(report.saw)}\n`,
  );
  expect(report.skipped).toBe(0);
  expect(report.cases).toBe(368);
  expect(report.saw["completion after a switch"]).toBeGreaterThan(0);
  for (const entry of ["composer", "starter"]) {
    const label = `dropped while the user stayed, ${entry}`;
    expect(report.saw[label]).toBeGreaterThan(0);
  }
  for (const project of PROJECTS)
    for (const name of CONNECTIONS) {
      const label = `arrived through ${name} in ${project}`;
      expect(report.saw[label]).toBeGreaterThan(0);
    }
}, 300_000);

// Known bugs, reported on Q-22329 and awaiting a decision. Each rule is right and
// the Playground breaks it. Each replays the shortest order that the same rule
// over every order printed, and passes only if that order still breaks that rule,
// so a replay that no longer fits fails. The fix drops the case here and its
// excuse above.

it("known bug: a late reply writes in the newly open project's composer (Q-22329)", async () => {
  const rule = "a late completion leaves the composer as it was";
  const replayed = checkProperty(
    (draw) =>
      runOrder(draw, ({ late }) =>
        late.some((l) => l.wrote === PROMPTS.starter) ? rule : undefined,
      ),
    { replay: [0, 1, 0, 2, 0] },
  );
  await expect(replayed).rejects.toMatchObject({
    rule,
    steps: [
      "starter send on alpha",
      "send",
      "switch to second",
      "server ids reply lands",
    ],
  });
});

// Each is a composer send on alpha. The starter chip raises the same notices.
it.each([
  {
    notice: TARGET_CHANGED,
    replay: [0, 0, 0, 2, 0],
    steps: ["send", "switch to second", "server ids reply lands"],
  },
  {
    notice: "no server ids",
    replay: [0, 0, 0, 2, 1],
    steps: ["send", "switch to second", "server ids reply fails"],
  },
  {
    notice: CHAT_CHANGED,
    replay: [0, 0, 0, 2, 2, 0],
    steps: [
      "send",
      "switch to second",
      "switch to first",
      "server ids reply lands",
    ],
  },
  {
    notice: "Couldn't connect to alpha.",
    replay: [0, 0, 1, 0, 2, 1],
    steps: [
      "switch to second",
      "send",
      "switch to first",
      "connection reply fails",
    ],
  },
])(
  "known bug: a late reply raises a notice: $notice (Q-22329)",
  async ({ notice, replay, steps }) => {
    const rule = "a late completion raises no notice";
    const replayed = checkProperty(
      (draw) =>
        runOrder(draw, ({ late }) =>
          late.some((l) => l.notices.includes(notice)) ? rule : undefined,
        ),
      { replay },
    );
    await expect(replayed).rejects.toMatchObject({
      rule,
      steps: ["composer send on alpha", ...steps],
    });
  },
);
