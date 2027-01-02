import { expect, it } from "vitest";
import { lateCallAfterClick } from "../../../test/support/web-clients/late-call.js";
import { createMemorySendJournal } from "../../../utils/harness/real-ui/drive-turn.js";
import { createInMemoryTurnWindowStore } from "../turn-windows.js";
import { isChromiumInstalled } from "../../../utils/browser-rendering-setup.js";

const installed = await isChromiumInstalled();
it.skipIf(!installed && !process.env.CI)(
  "does not carry a local approval into a replacement endpoint",
  async () => {
    const turns = createInMemoryTurnWindowStore();
    const connectorId = "conn-fixture-0123456789abcdef";
    const turnId = "turn";
    turns.open({
      connectorId,
      turnId,
      runId: "run",
      approve: async () => ({ allow: true }),
    });
    const journal = createMemorySendJournal();
    const result = await lateCallAfterClick({
      connectorId,
      turnId,
      journal,
      first: { turns },
      second: {},
      async afterDisconnect() {
        expect(await journal.read(turnId)).toMatchObject({ state: "sending" });
        expect(turns.active(connectorId)?.turnId).toBe(turnId);
      },
    });
    expect(result.sends).toEqual(["late fixture call"]);
    expect(result.calls).toEqual([]);
    expect(result.reply).toContain("No MCPJam run");
  },
  60000,
);
