import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import {
  endLocalHarnessSession,
  getLocalHarnessSession,
  registerLocalHarnessSession,
  resetLocalHarnessRegistryForTests,
  stopAllLocalHarnessSessions,
  stopLocalHarnessGrant,
  stopLocalHarnessWorkspace,
} from "../session-registry.js";

vi.mock("../../../logger.js", () => ({ logger: { warn: () => {} } }));

/**
 * Two chats and two folders, stopped from every button at once. Stopping takes
 * a while and sometimes leaves a process behind.
 */
const CHATS = ["chat-1", "chat-2"];
const FOLDERS = ["folder-1", "folder-2"];

interface Tree {
  name: string;
  chat: string;
  folder: string;
  running: boolean;
  stopping: boolean;
  gatewayOpen: boolean;
  released: number;
}

/** `judgeMidStop`: also judge a folder stop pressed while a run is stopping. */
async function pressEveryButton({ judgeMidStop }: { judgeMidStop: boolean }) {
  const report = await checkProperty(
    async (draw) => {
      resetLocalHarnessRegistryForTests();
      const trees: Tree[] = [];
      const settle: Array<(stopped: boolean) => void> = [];
      let broken: string | undefined;

      function start(chat: string, folder: string) {
        const tree: Tree = {
          name: `process ${trees.length + 1}`,
          chat,
          folder,
          running: true,
          stopping: false,
          gatewayOpen: true,
          released: 0,
        };
        trees.push(tree);
        draw.note(`${tree.name} starts for ${chat} in ${folder}`);
        registerLocalHarnessSession({
          sessionId: chat,
          runtimeId: "runtime",
          workspaceGrantId: folder,
          grantId: folder,
          userId: "user",
          brokerRunId: null,
          gateway: null,
          relay: {
            hold: () => (tree.gatewayOpen = false),
            close: async () => {},
          },
          revokeLease: async () => {
            if (draw.choice(3) === 3) throw new Error("offline");
          },
          releaseRuntime: async () => {
            tree.released += 1;
            if (tree.running) broken = "a running process keeps its files";
          },
          startedAt: 0,
          stop: () => {
            if (tree.stopping) broken = "a process is stopped once at a time";
            if (tree.gatewayOpen) broken = "it loses model access first";
            tree.stopping = true;
            return new Promise((resolve) => {
              settle.push((stopped) => {
                tree.stopping = false;
                if (stopped) tree.running = false;
                draw.note(`${tree.name} ${stopped ? "stopped" : "got away"}`);
                resolve(stopped ? { stopped } : { stopped, escaped: 1 });
              });
            });
          },
        });
      }

      for (let left = draw.choice(14); left >= 0; left--) {
        const chat = draw.pick(CHATS);
        const folder = draw.pick(FOLDERS);
        const next = draw.pick([
          "start",
          "settle",
          "end",
          "all",
          "folder",
          "grant",
        ] as const);
        if (next === "start") {
          // A turn waits for the last one in its chat.
          if (!getLocalHarnessSession(chat)) start(chat, folder);
        } else if (next === "settle") {
          settle.shift()?.(draw.choice(2) < 2);
        } else if (next === "end") {
          draw.note(`end ${chat}`);
          void endLocalHarnessSession(chat);
        } else if (next === "all") {
          draw.note("stop all");
          void stopAllLocalHarnessSessions();
        } else if (next === "grant") {
          draw.note(`take back ${folder}`);
          void stopLocalHarnessGrant("user", folder);
        } else {
          const before = trees.filter((tree) => tree.folder === folder);
          const judged = judgeMidStop || !before.some((tree) => tree.stopping);
          draw.note(`stop ${folder}`);
          void stopLocalHarnessWorkspace(folder).then((stopped) => {
            draw.note(`${folder} ${stopped ? "is" : "is not"} safe to delete`);
            if (judged && stopped && before.some((tree) => tree.running)) {
              broken = "a folder in use is not called stopped";
            }
            if (stopped) draw.saw("stopped folder");
          });
        }
        await nextTurn();
        if (broken) return broken;
      }

      // Whatever got away, pressing Stop all again reaches it.
      while (settle.length) {
        settle.shift()!(true);
        await nextTurn();
      }
      const left = trees.filter((tree) => tree.running);
      if (left.length) draw.saw("got away");
      const all = stopAllLocalHarnessSessions();
      await nextTurn();
      while (settle.length) {
        settle.shift()!(true);
        await nextTurn();
      }
      if ((await all).stopped !== left.length)
        return "it counts what it stopped";
      if (trees.some((tree) => tree.running)) return "nothing is out of reach";
      if (trees.some((tree) => tree.released !== 1)) {
        return "each gives its files back once";
      }
      return broken;
    },
    { runs: 3_000, seed: 20261234 },
  );
  expect(report.saw["got away"]).toBeGreaterThan(100);
  expect(report.saw["stopped folder"]).toBeGreaterThan(100);
}

it("never loses a running process, and never calls one stopped", async () => {
  await pressEveryButton({ judgeMidStop: false });
});

// Fails today: stopping a folder does not wait for a run that something else is
// already stopping, so it can call the folder safe to delete too early. The fix
// removes this mark. https://app.kestral.ai/workspace/yhNILB2/task/PP-447
it.fails(
  "calls a folder safe to delete only once every stop in it has worked",
  async () => {
    await pressEveryButton({ judgeMidStop: true });
  },
);
