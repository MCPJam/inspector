/**
 * After a crash, the next start of MCPJam stops only leftover processes it can
 * prove are its own and abandoned, and remembers each one until it is down.
 * The first test tries every combination of what the computer can answer.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { checkProperty } from "@mcpjam/testing/property";
import {
  probeProcess,
  probeProcessGroup,
  terminateOwnedProcessGroup,
} from "../process-identity.js";
import {
  listProcessRecords,
  reclaimAbandonedProcesses,
  recordProcess,
} from "../process-registry.js";

vi.mock("../../../logger.js", () => ({ logger: { warn: () => {} } }));
vi.mock("../process-identity.js", () => ({
  probeProcess: vi.fn(),
  probeProcessGroup: vi.fn(),
  supportsOwnershipProof: () => true,
  terminateOwnedProcessGroup: vi.fn(),
}));

let home: string;
beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "mcpjam-janitor-"));
  vi.stubEnv("HOME", home);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

const OWNER = 100;
const ROOT = 200;
/** What looking at a pid can say, against the process we wrote down. */
const LOOKS = {
  gone: { state: "gone" },
  "could not look": { state: "unknown", reason: "no access" },
  same: { state: "alive", identity: "ours" },
  "someone else's": { state: "alive", identity: "theirs" },
} as const;
type Look = keyof typeof LOOKS;
/** How a kill can end, and what the report calls it. */
const ENDINGS: Record<string, string> = {
  graceful: "terminated",
  forced: "terminated",
  "already-gone": "already-gone",
  "not-owned": "not-owned",
  escaped: "escaped",
  unknown: "skipped-unprovable",
};
const looks = Object.keys(LOOKS) as Look[];

const RECORD: Parameters<typeof recordProcess>[0] = {
  sessionId: "s",
  supervisorNonce: "them",
  supervisorPid: OWNER,
  supervisorBirthIdentity: "ours",
  runtimeId: "r",
  rootPid: ROOT,
  processBirthIdentity: "ours",
  startedAt: "",
  workspaceGrantId: "w",
  targetKind: "local-native",
  lifecycleState: "running",
  sessionStateDir: "/nowhere",
};

it("kills only what it can prove is ours and abandoned, and forgets only what is down", async () => {
  await checkProperty(
    async (draw) => {
      const owner = draw.pick([
        ...looks,
        "us" as const,
        "not written down" as const,
      ]);
      const root = draw.pick(looks);
      const group =
        root === "gone" ? draw.pick(["empty", "live", "unknown"]) : "empty";
      const ending =
        root === "same" ? draw.pick(Object.keys(ENDINGS)) : "graceful";
      const folder = draw.pick([
        "harness-local-sessions/s",
        "harness-local-sessions",
        "harness-local-sessions/../s",
      ]);
      const dir = `${home}/.mcpjam/${folder}`;
      draw.note(`owner: ${owner}`);
      draw.note(`root: ${root}, group: ${group}, killing it: ${ending}`);

      // An owner that is us, or unknown, is safe even if its pid looks gone.
      const ownerLooks = owner in LOOKS ? LOOKS[owner as Look] : LOOKS.gone;
      vi.mocked(probeProcess).mockImplementation(async (pid) =>
        pid === ROOT ? LOOKS[root] : ownerLooks,
      );
      vi.mocked(probeProcessGroup).mockResolvedValue(
        group as Awaited<ReturnType<typeof probeProcessGroup>>,
      );
      vi.mocked(terminateOwnedProcessGroup)
        .mockReset()
        .mockResolvedValue({ outcome: ending } as Awaited<
          ReturnType<typeof terminateOwnedProcessGroup>
        >);
      mkdirSync(dir, { recursive: true });
      const { supervisorPid, supervisorBirthIdentity, ...noOwner } = RECORD;
      await recordProcess({
        ...noOwner,
        ...(owner !== "not written down" && {
          supervisorPid,
          supervisorBirthIdentity,
        }),
        supervisorNonce: owner === "us" ? "me" : "them",
        sessionStateDir: dir,
      });
      const [result, ...more] = await reclaimAbandonedProcesses({
        liveNonce: "me",
      });
      const kept = (await listProcessRecords()).length === 1;
      if (more.length || result?.sessionId !== "s")
        return "each gets an answer";

      const abandoned = owner === "gone" || owner === "someone else's";
      const kill = abandoned && root === "same";
      const sent = vi.mocked(terminateOwnedProcessGroup).mock.calls.length;
      if (sent !== (kill ? 1 : 0))
        return "kills only what is ours and abandoned";

      const down =
        (kill && ["graceful", "forced", "already-gone"].includes(ending)) ||
        (abandoned && root === "gone" && group === "empty");
      if (kept === down) return "forgets only what is down";
      const session = folder === "harness-local-sessions/s";
      if (existsSync(dir) === (down && session)) {
        return "deletes only that session's folder, once it is down";
      }

      const says = !abandoned
        ? "skipped-live-supervisor"
        : root === "same"
          ? ENDINGS[ending]
          : root === "someone else's"
            ? "not-owned"
            : root === "could not look" || group === "unknown"
              ? "skipped-unprovable"
              : group === "live"
                ? "escaped"
                : "already-gone";
      draw.saw(says);
      if (result.outcome !== says) return `says ${says}`;
    },
    { everyCase: true, maxCases: 10_000 },
  );
});

// PP-447: the next run in a chat replaces the record of the last one.
it.fails(
  "remembers a process that is still running when its chat goes on",
  async () => {
    vi.mocked(probeProcess).mockResolvedValue(LOOKS.gone);
    vi.mocked(probeProcessGroup).mockResolvedValue("live");
    await recordProcess(RECORD);
    await reclaimAbandonedProcesses({ liveNonce: "me" });

    await recordProcess({ ...RECORD, supervisorNonce: "me", rootPid: 300 });

    const pids = (await listProcessRecords()).map((record) => record.rootPid);
    expect(pids).toContain(ROOT);
  },
);
