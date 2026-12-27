import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";

/**
 * One chat on this computer: messages are sent and runs are stopped in any
 * order. Stopping takes a while and sometimes leaves the process behind.
 */
const machine = vi.hoisted(() => ({
  root: "",
  running: false,
  leases: 0,
  stops: [] as Array<(worked: boolean) => void>,
}));

vi.mock("../../../logger.js", () => ({
  logger: { info: () => {}, warn: () => {}, debug: () => {} },
}));
vi.mock("../grants.js", () => ({ localHarnessStateRoot: () => machine.root }));
vi.mock("../instance-key.js", () => ({
  readLocalInstanceIdentity: async () => ({ machineId: "m", keyId: "key" }),
  getRegisteredKeyId: () => "key",
}));
vi.mock("../runtime-install.js", () => ({
  readRuntimeInstallStatus: async () => ({
    state: "ready",
    packVersion: "pack",
    digest: `sha256:${"a".repeat(64)}`,
    runtimeRoot: "/nonexistent/runtime",
  }),
  runtimeInstallRoot: () => join(machine.root, "runtime"),
  noteRuntimeLaunch: async () => {},
}));
vi.mock("../availability.js", () => ({
  resolveLocalHarnessAvailability: async () => ({
    available: true,
    plan: {
      target: { workspaceGrantId: "folder" },
      manifest: {},
      runtime: { runtimeId: "runtime", nodePath: "/nonexistent/node" },
      workspacePath: "/nonexistent/folder",
      permissionMode: "allow-edits",
      grantId: "grant",
    },
  }),
}));
vi.mock("../../harness-model-broker.js", () => ({
  revokeHarnessModelBroker: async () => {},
  startLoopbackModelBroker: async () => {
    machine.leases += 1;
    return {
      ok: true,
      runId: "run",
      expiresAt: Date.now() + 60_000,
      protocol: "anthropic",
      proxyBaseUrl: "https://api.example.test/proxy",
      delivery: "inspector-loopback-gateway",
      lease: "lease",
    };
  },
}));
vi.mock("../model-gateway.js", () => ({
  startLocalModelGateway: async () => ({
    baseUrl: "http://127.0.0.1:1",
    port: 1,
    sessionCapability: "cap",
    revoke: () => {},
    close: async () => {},
    hold: () => {},
  }),
}));
vi.mock("../node-launcher.js", () => ({
  resolveNodeLauncher: () => ({ command: "node", args: [] }),
}));
vi.mock("../supervisor.js", () => ({
  LocalHarnessSupervisor: class {
    ownsPid = () => false;
    liveProcessCount = () => (machine.running ? 1 : 0);
    stopSession = () =>
      new Promise((resolve) => {
        machine.stops.push((worked) => {
          if (worked) machine.running = false;
          resolve(worked ? { stopped: true } : { stopped: false, escaped: 1 });
        });
      });
  },
}));

const { prepareLocalHarnessTurn } = await import("../local-turn.js");
const {
  endLocalHarnessSession,
  resetLocalHarnessRegistryForTests,
  stopAllLocalHarnessSessions,
  stopLocalHarnessGrant,
  stopLocalHarnessWorkspace,
} = await import("../session-registry.js");

const STOPS: Record<string, () => Promise<unknown>> = {
  Stop: () => endLocalHarnessSession("chat"),
  "Stop all": () => stopAllLocalHarnessSessions(),
  "stop the folder": () => stopLocalHarnessWorkspace("folder"),
  "take back the folder": () => stopLocalHarnessGrant("person", "grant"),
};

function send() {
  return prepareLocalHarnessTurn({
    sessionId: "chat",
    runId: "run",
    harnessId: "claude-code",
    modelId: "claude-haiku",
    projectId: "project",
    bearer: "bearer",
    requireToolApproval: true,
    target: {
      kind: "local-native",
      machineId: "m",
      workspaceGrantId: "folder",
      runtimeId: "runtime",
      permissionProfile: "workspace-edits",
      policyVersion: "v1",
      actingUserId: "person",
      grantToken: "token",
    },
    actor: {
      isGuest: false,
      isScenarioSession: false,
      isJourneySession: false,
    },
  });
}

/** `sendMidStop`: also send while a stop is still under way. */
async function chat({ sendMidStop }: { sendMidStop: boolean }) {
  const report = await checkProperty(
    async (draw) => {
      resetLocalHarnessRegistryForTests();
      machine.running = false;
      machine.stops = [];

      for (let left = 3 + draw.choice(9); left > 0; left--) {
        const next = draw.pick(["send", "stop", "settle"] as const);
        if (next === "stop") {
          const button = draw.pick(Object.keys(STOPS));
          draw.note(`press ${button}`);
          void STOPS[button]();
          await nextTurn();
        } else if (next === "settle") {
          const worked = draw.choice(2) < 2;
          draw.note(worked ? "the process ends" : "the process gets away");
          machine.stops.shift()?.(worked);
          await nextTurn();
        } else {
          const stopping = machine.stops.length > 0;
          if (stopping && !sendMidStop) continue;
          const { running, leases } = machine;
          const sent = await send();
          draw.note(sent.ok ? "a run starts" : `refused: ${sent.status}`);
          if (sent.ok && running) return "one run at a time in a chat";
          if (!sent.ok && !running) return "a stopped chat takes a message";
          if (!sent.ok && machine.leases !== leases) {
            return "a refused message pays for nothing";
          }
          if (!sent.ok && sent.status !== "session-still-running") {
            return "it says the old run is still there";
          }
          if (sent.ok) machine.running = true;
          draw.saw(sent.ok ? "started" : "refused");
          if (stopping) draw.saw("sent mid-stop");
        }
      }
    },
    { runs: 400, seed: 20261227 },
  );
  expect(report.saw["started"]).toBeGreaterThan(50);
  expect(report.saw["refused"]).toBeGreaterThan(50);
  if (sendMidStop) expect(report.saw["sent mid-stop"]).toBeGreaterThan(50);
}

beforeAll(async () => {
  machine.root = await mkdtemp(join(tmpdir(), "mcpjam-stop-send-"));
});
afterAll(() => rm(machine.root, { recursive: true, force: true }));

it("starts a run only when the chat's last one has ended", async () => {
  await chat({ sendMidStop: false });
});

// Fails today: while a run is being stopped, a new one starts beside it, and
// the stop then ends the new one too. The fix removes this mark.
// https://app.kestral.ai/workspace/yhNILB2/task/PP-447
it.fails(
  "refuses a message until the run being stopped has ended",
  async () => {
    await chat({ sendMidStop: true });
  },
);
