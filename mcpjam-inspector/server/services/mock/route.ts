/**
 * The mock route's handler, for both doors.
 *
 * Over HTTP the bearer is the caller's own MCPJam API key or OAuth token. It
 * proves who they are to the backend and opens the real server, and it is
 * never a grant. In process, a dialer passes the grant it holds together with
 * the auth context it just authorized with, and the grant is honored only with
 * that context (`registry.ts`). Either way the backend decides on every
 * request whether this caller may open this mock, and the version served is
 * the backend's answer; nothing about the answer is kept for the next request.
 *
 * A mock is built for one caller and one request, with the SDK runtime and
 * that caller's own connection to the real server (`forwarding.ts`), so
 * nothing of one caller's credentials reaches another.
 *
 * A mock with sign-in has two more doors over HTTP (`sign-in-door.ts`): a mock
 * token, and no bearer at all. An anonymous caller is served with inert
 * record and task stores, no outcome reports, and live calls only for the
 * tools the backend allows, without credentials (`anonymous-forward.ts`).
 */
import { randomUUID } from "node:crypto";
import {
  buildMock,
  listMockSkills,
  MockRecordRefusedError,
  NO_REAL_SERVER,
  type MockCallEvent,
  type MockRealServer,
  type MockRecordStore,
  type MockStateContext,
  type MockTaskStore,
} from "@mcpjam/sdk/mocks";
import type { ManagerCallerContext } from "../../routes/web/auth.js";
import { logger } from "../../utils/logger.js";
import type { MockCallMark } from "../../../shared/mock-answer-span.js";
import { fullManifestDigest } from "../../../shared/server-skill-refs.js";
import { MOCK_CALLS_HEADER, formatMockCalls } from "./answer-marks.js";
import { actorDigest, resolveMock, type ResolvedMock } from "./backend.js";
import { anonymousLiveReal } from "./anonymous-forward.js";
import { openAuthorizedReal, type OpenReal } from "./connection.js";
import { acquireSharedBus, createEventBus, sharedBusKey, withFeed } from "./event-bus.js";
import { reportMockOutcome } from "./call-outcomes.js";
import type { resolveMockToken } from "./auth-backend.js";
import {
  admitAnonymous,
  admitMockToken,
  signInRefusal,
  SIGN_IN_REFUSALS,
  type AdmittedCaller,
  type MockTokenDoor,
} from "./sign-in-door.js";
import type { anonymousSignIn } from "./sign-in-descriptor.js";
import { checkForwardWithBackend, type ForwardVerdict } from "./forward-policy.js";
import { takeMockForward } from "./forward-fan-out.js";
import { forwardingRealServer, type ForwardingReal } from "./forwarding.js";
import { IN_APP_REFUSAL_MESSAGES, MockRefusal, mockRefusalResponse } from "./refusal.js";
import type { MockDialProfile, MockDoorContext } from "./registry.js";
import { backendRecordStore } from "./record-store.js";
import { readRequestFacts, runOfUrl } from "./request-facts.js";
import { backendTaskStore } from "./task-store.js";

export const MOCK_VERSION_HEADER = "x-mcpjam-mock-version";
export const DEFAULT_MOCK_PROFILE: MockDialProfile = { timeoutMs: 30_000 };

const JOURNEY_DISCOVERY_METHODS = new Set([
  "server/discover",
  "initialize",
  "notifications/initialized",
  "ping",
  "tools/list",
  "resources/list",
  "resources/templates/list",
  "prompts/list",
]);

/** Who is calling and how they proved it, whichever door they came through. */
export type MockDoor =
  | {
      kind: "http";
      bearerToken: string;
      caller: ManagerCallerContext;
      profile: MockDialProfile;
      /** A bearer the backend's functions accept for this caller, when the request's own is not one (an API key). */
      convexBearer?: () => Promise<string>;
    }
  | ({ kind: "in-process" } & MockDoorContext)
  | ({ kind: "mock-token"; profile: MockDialProfile } & MockTokenDoor)
  | { kind: "anonymous"; profile: MockDialProfile };

/** What the stores are built from: the mock, the door, and the bearer the backend takes for this caller. */
type StoreInput = { mockId: string; door: MockDoor; bearer: () => Promise<string> };

export interface MockRouteDeps {
  resolve?: typeof resolveMock;
  open?: OpenReal;
  /** The token door (default: the backend's, with the service credential). */
  resolveToken?: typeof resolveMockToken;
  /** The anonymous door's answer (default: the backend's, kept 30 s). */
  anonymous?: typeof anonymousSignIn;
  /** Where tasks live (default: the backend's, through the caller's own bearer). */
  taskStore?: (input: StoreInput) => MockTaskStore;
  /** Where records live (default: the backend's, through the caller's own bearer). */
  recordStore?: (input: StoreInput & { version: number }) => MockRecordStore;
  /** The forwarding policy and access check (default: the backend's). */
  check?: (input: {
    resolved: ResolvedMock;
    door: MockDoor;
    signal?: AbortSignal;
  }) => Promise<ForwardVerdict>;
}

/**
 * Only who the caller is, never the request they came in on: the caller's own
 * request log context must not be rewritten with the mock's details.
 */
function identityOf({ authMethod, workosUserId, mcpjamOrganizationId }: ManagerCallerContext) {
  return {
    ...(authMethod && { authMethod }),
    ...(workosUserId && { workosUserId }),
    ...(mcpjamOrganizationId && { mcpjamOrganizationId }),
  };
}

/** The response with these headers added, holding the connection until its body is read or dropped. */
function finish(response: Response, added: Record<string, string>, release: () => Promise<void>) {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(added)) headers.set(name, value);
  const init = { status: response.status, statusText: response.statusText, headers };
  // `release` never rejects: it logs its own failure.
  const settle = () => void release();
  if (!response.body) {
    settle();
    return new Response(null, init);
  }
  const reader = response.body.getReader();
  return new Response(
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            controller.close();
            settle();
          } else {
            controller.enqueue(value);
          }
        } catch (error) {
          settle();
          controller.error(error);
        }
      },
      async cancel(reason) {
        try {
          await reader.cancel(reason);
        } finally {
          settle();
        }
      },
    }),
    init,
  );
}

const taskStoreFor = ({ mockId, bearer }: StoreInput) => backendTaskStore(bearer, mockId);

const recordStoreFor = ({ mockId, version, bearer }: StoreInput & { version: number }) =>
  backendRecordStore(bearer, mockId, version);

/** Stores that hold nothing, for an anonymous caller: records and tasks belong to a signed-in identity. */
const NOT_ANONYMOUS = "Records and tasks belong to a signed-in identity. Sign in to this mock, then try again.";
const INERT_RECORDS: MockRecordStore = {
  execute: async () => {
    throw new MockRecordRefusedError(NOT_ANONYMOUS);
  },
};
const INERT_TASKS: MockTaskStore = {
  create: async () => {
    throw new Error(NOT_ANONYMOUS);
  },
  get: async () => undefined,
  list: async () => [],
  update: async () => undefined,
};

const refuseOpen: OpenReal = async () => {
  throw new Error("An anonymous caller has no connection to the real server.");
};

/** Who is calling, as the backend answered for the door they came through, or a refusal already made. */
async function admit(
  request: Request,
  mockId: string,
  door: MockDoor,
  deps: MockRouteDeps,
): Promise<AdmittedCaller | Response> {
  if (door.kind === "mock-token") return admitMockToken(mockId, door, deps.resolveToken);
  if (door.kind === "anonymous") return admitAnonymous(request, mockId, deps.anonymous);
  const caller = identityOf(door.caller);
  if (door.kind === "in-process" && door.signIn) {
    if (door.journeyRun !== undefined || door.journeyReferenceBase) throw new MockRefusal("forbidden");
    // MCPJam's own dialer holds the person's stored sign-in: the token door
    // names them, and the dialer's own bearer serves them.
    const admitted = await admitMockToken(
      mockId,
      { resolveCredential: door.grant, downstreamBearer: async () => door.bearerToken },
      deps.resolveToken,
      door.pinnedVersion,
    );
    const person = admitted.caller.workosUserId;
    // A dialer with no user id is no one the token can name: refuse it.
    if (
      admitted.resolved.projectId !== door.projectId ||
      !caller.workosUserId ||
      caller.workosUserId !== person
    ) {
      throw new MockRefusal("forbidden");
    }
    return { ...admitted, caller, bearerToken: door.bearerToken };
  }
  // The URL or the hosted runner's private binding selects a run. The backend
  // checks ownership and epoch on every request.
  const journeyRun = door.kind === "in-process" ? door.journeyRun : undefined;
  const run = door.kind === "http" ? runOfUrl(request.url) : journeyRun;
  if (run === "incomplete") throw new MockRefusal("run_url_invalid");
  const grant = door.kind === "in-process" && !journeyRun ? door.grant : undefined;
  const { bearerToken } = door;
  const resolved = await (deps.resolve ?? resolveMock)({ mockId, caller, bearerToken, grant, ...(run && { run }) });
  // A grant minted for one project opens nothing in another, whatever the
  // dialer's own context says.
  if (door.kind === "in-process") {
    if (door.projectId !== resolved.projectId) throw new MockRefusal("forbidden");
    if (door.pinnedVersion !== undefined && (resolved.mockId !== mockId || resolved.version !== door.pinnedVersion)) {
      throw new MockRefusal("forbidden");
    }
    if (door.journeyReferenceBase &&
      (door.pinnedVersion === undefined ||
       resolved.baseServerId !== door.journeyReferenceBase.serverId ||
       resolved.baseJourneyReferenceVersion !== door.journeyReferenceBase.version)) {
      throw new MockRefusal("forbidden");
    }
    if (journeyRun !== undefined && (resolved.baseServerId ||
        (journeyRun && (resolved.run?.runId !== journeyRun.runId || resolved.run.epoch !== journeyRun.epoch)))) {
      throw new MockRefusal("forbidden");
    }
  }
  return { resolved, caller, bearerToken };
}

async function reviewedSkillFile(
  resolved: ResolvedMock,
  scope: MockDoorContext["journeySkillScope"],
  uri: string,
) {
  if (!scope || scope.serverId !== resolved.mockId) return false;
  const skill = scope.skills.find((entry) => entry.files.some((file) => file.uri === uri));
  if (!skill || skill.files.some((file) => scope.excludedUris.includes(file.uri))) return false;
  const approved = skill.files.find((file) => file.uri === uri);
  if (!approved) return false;
  // Use the SDK's own manifest, not a URI prefix or a matching resource template.
  const listed = await listMockSkills(resolved.definition, []);
  const resources = listed.find((entry) => entry.uri === skill.uri)?.resources;
  if (!Array.isArray(resources)) return false;
  const file = resources.find((entry) => entry.uri === uri);
  return file?.digest === `sha256:${approved.digest}` &&
    file.size === approved.size && (await fullManifestDigest(resources)) === skill.manifestDigest;
}

export async function serveMock(
  request: Request,
  mockId: string,
  door: MockDoor,
  deps: MockRouteDeps = {},
): Promise<Response> {
  const journeyRun = door.kind === "in-process" ? door.journeyRun : undefined;
  const journey = journeyRun !== undefined;
  const reference = door.kind === "in-process" && !!door.journeyReferenceBase;
  const journeyFacts = journey || reference ? await readRequestFacts(request) : undefined;
  const skillDoor = door.kind === "in-process" && journey && !reference &&
    door.pinnedVersion !== undefined && door.profile.advertiseSkillsExtension;
  if (
    journeyFacts &&
    !JOURNEY_DISCOVERY_METHODS.has(journeyFacts.method ?? "") &&
    !(skillDoor && journeyFacts.method === "skills/list") &&
    !(skillDoor && journeyRun && journeyFacts.resourceUri) &&
    !((journeyRun || reference) && journeyFacts.method === "tools/call" && !journeyFacts.taskCall)
  ) {
    return mockRefusalResponse("forbidden");
  }
  let admitted: AdmittedCaller;
  try {
    const answer = await admit(request, mockId, door, deps);
    if (answer instanceof Response) return answer;
    admitted = answer;
  } catch (error) {
    if (error instanceof MockRefusal) {
      if (door.kind !== "in-process" && SIGN_IN_REFUSALS.has(error.kind)) return signInRefusal(mockId, error.kind);
      const message = door.kind === "in-process" ? IN_APP_REFUSAL_MESSAGES[error.kind] : undefined;
      const authMethod = "caller" in door ? door.caller.authMethod : undefined;
      return mockRefusalResponse(error.kind, { authMethod, ...(message ? { message } : {}) });
    }
    logger.error("[mock-route] resolving a mock failed", error, { mockId });
    return mockRefusalResponse("unavailable");
  }
  const { resolved, caller, bearerToken } = admitted;
  if (journeyFacts?.resourceUri && (door.kind !== "in-process" ||
      !await reviewedSkillFile(resolved, door.journeySkillScope, journeyFacts.resourceUri))) {
    return mockRefusalResponse("forbidden");
  }
  const facts = journeyFacts ?? await readRequestFacts(request);
  const anonymous = door.kind === "anonymous";
  // A mock token never goes past the token door.
  const grant = door.kind === "in-process" && !door.signIn ? door.grant : undefined;
  // The backend's functions take the request's own bearer, except an API key's (minted for the person behind it).
  const bearer = async () => (door.kind === "http" && door.convexBearer ? door.convexBearer() : bearerToken);

  const check = async (signal?: AbortSignal): Promise<ForwardVerdict> =>
    // Never as a person for an anonymous caller: its live calls go out on their own connection, below.
    anonymous
      ? { allowed: false, reason: "blocked_by_policy" }
      : deps.check
      ? deps.check({ resolved, door, signal })
      : checkForwardWithBackend({
          mockId,
          version: resolved.version,
          caller,
          bearerToken,
          grant,
          signal,
        });
  // An ordinary connection works on the version's shared records; a run's URL on the run's own copy.
  const context: MockStateContext = resolved.run
    ? { scope: "run", runId: resolved.run.runId, epoch: resolved.run.epoch }
    : { scope: "version" };
  let forwarding: ForwardingReal | undefined;
  let real: MockRealServer = NO_REAL_SERVER;
  let anonymousLive: ReturnType<typeof anonymousLiveReal> | undefined;
  if (resolved.baseServerId) {
    forwarding = forwardingRealServer({
      resolved: { ...resolved, baseServerId: resolved.baseServerId },
      caller,
      bearerToken,
      profile: door.profile,
      signal: request.signal,
      open: anonymous ? refuseOpen : (deps.open ?? openAuthorizedReal),
      check,
      ...(facts.taskCall && { taskCall: facts.taskCall }),
      // Only MCPJam's own dialers fan out this way; the HTTP door has its own limits.
      ...(door.kind === "in-process" && {
        takeForward: () => takeMockForward(caller.workosUserId ?? actorDigest(caller, bearerToken)),
      }),
    });
    real = forwarding.real;
    if (anonymous && admitted.liveCalls) {
      const { liveCalls } = admitted;
      anonymousLive = anonymousLiveReal({ mockId, base: real, liveCalls, profile: door.profile, signal: request.signal });
      real = anonymousLive.real;
    }
  }
  // One bus per caller and mock version, so a stream on one request hears a
  // change a saved case raised on another; a stream also hears, privately, what
  // the real server sends while it is open.
  const onBusError = (error: unknown) =>
    logger.warn("[mock-route] a change listener failed", {
      error: error instanceof Error ? error.name : typeof error,
    });
  const sharedBus = acquireSharedBus(
    // Anonymous callers are strangers to each other: each request gets a bus of its own.
    anonymous || reference
      ? `anonymous|${randomUUID()}`
      : sharedBusKey({ caller, bearerToken, mockId, version: resolved.version, run: resolved.run }),
    onBusError,
  );
  const feedBus = facts.listen && forwarding ? createEventBus(onBusError) : undefined;
  const stopFeed = feedBus && forwarding && facts.listen
    ? await forwarding.feedChanges(facts.listen, feedBus.publish)
    : undefined;
  const release = async () => {
    await stopFeed?.();
    sharedBus.release();
    await forwarding?.close();
    await anonymousLive?.close();
  };
  const marks: MockCallMark[] = [];
  const observer = (event: MockCallEvent) => {
    if (event.cause !== undefined) {
      logger.warn("[mock-route] a forward was refused: the policy could not be read", {
        mockId,
        error: event.cause instanceof Error ? event.cause.name : typeof event.cause,
      });
    }
    const mark: MockCallMark = {
      mockId,
      version: resolved.version,
      tool: event.tool,
      source: event.source,
      ...(event.realTool && resolved.baseServerId
        ? { realServerId: resolved.baseServerId, realTool: event.realTool }
        : {}),
      ...(event.caseIndex !== undefined ? { caseIndex: event.caseIndex } : {}),
      ...(event.catchAll ? { catchAll: true } : {}),
      ...(event.refusal ? { refusal: event.refusal } : {}),
    };
    marks.push(mark);
    // Every door with a person reports, with the backend's bearer for them
    // (never a mock token); the HTTP door's answer may have streamed before this ran.
    if (!anonymous) reportMockOutcome(actorDigest(caller, bearerToken), { caller, bearerToken }, mark);
    // In process the mark goes straight to the running call, so an answer that
    // streams is marked too; its headers were sent before the call settled.
    if (door.kind === "in-process") door.onCall?.(mark);
  };
  try {
    const response = await buildMock(resolved.definition, real, {
      observer,
      bus: feedBus ? withFeed(sharedBus.bus, feedBus) : sharedBus.bus,
      records: {
        store: anonymous || reference ? INERT_RECORDS : (deps.recordStore ?? recordStoreFor)({ mockId, version: resolved.version, door, bearer }),
        context,
      },
      ...(admitted.auth && { auth: admitted.auth }),
      tasks: {
        store: anonymous || journey || reference ? INERT_TASKS : (deps.taskStore ?? taskStoreFor)({ mockId, door, bearer }),
        owner: caller.workosUserId ?? actorDigest(caller, bearerToken),
        onError: (error) =>
          logger.warn("[mock-route] a mock task could not be stored", {
            mockId,
            error: error instanceof Error ? error.name : typeof error,
          }),
      },
    }).fetch(request, {
      // Names the caller by a digest; carries no credential.
      authInfo: {
        token: "",
        clientId: actorDigest(caller, bearerToken).slice(0, 16),
        scopes: [],
        extra: { mockId, version: resolved.version },
      },
    });
    return finish(
      response,
      {
        [MOCK_VERSION_HEADER]: String(resolved.version),
        ...(door.kind !== "in-process" && marks.length > 0 && { [MOCK_CALLS_HEADER]: formatMockCalls(marks) }),
      },
      release,
    );
  } catch (error) {
    await release();
    if (request.signal.aborted) throw error;
    logger.error("[mock-route] a mock failed while serving", error, { mockId });
    return mockRefusalResponse("unavailable");
  }
}

/** The handler the registry holds for MCPJam's own dialers. */
export function inProcessMockHandler(deps: MockRouteDeps = {}) {
  return (mockId: string, request: Request, door: MockDoorContext) =>
    serveMock(request, mockId, { kind: "in-process", ...door }, deps);
}
