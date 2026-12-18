import { expect, it, vi } from "vitest";
import { runFixtureIteration } from "../journey-fixture";

function fixture() {
  const calls: string[] = [];
  const controller = new AbortController();
  const control = {
    seed: vi.fn(async () => {
      calls.push("seed");
    }),
    checkBaseline: vi.fn(async () => {
      calls.push("baseline");
      return true;
    }),
    checkOutcome: vi.fn(async () => {
      calls.push("outcome");
      return true;
    }),
    restore: vi.fn(async () => {
      calls.push("restore");
    }),
    checkRestoration: vi.fn(async () => {
      calls.push("restoration");
      return true;
    }),
  };
  const run = vi.fn(async () => {
    calls.push("agent");
  });
  const execute = () => runFixtureIteration(control, controller.signal, run);
  return { calls, controller, control, run, execute };
}

it("isolates fixed fixture checks from the agent and returns only verdicts", async () => {
  const f = fixture();
  expect(await f.execute()).toEqual({ outcome: "verified", restored: true });
  expect(f.calls).toEqual([
    "seed",
    "baseline",
    "agent",
    "outcome",
    "restore",
    "restoration",
  ]);
  expect(f.run).toHaveBeenCalledWith();
});

it("requires independent readback even after a successful reset", async () => {
  const f = fixture();
  f.control.checkRestoration.mockResolvedValue(false);
  expect(await f.execute()).toEqual({ outcome: "verified", restored: false });
});

it("blocks bad baselines and suppresses raw provider errors", async () => {
  const f = fixture();
  f.control.checkBaseline
    .mockResolvedValueOnce(false)
    .mockRejectedValueOnce(new Error("private"));
  for (let i = 0; i < 2; i++)
    expect(await f.execute()).toEqual({ outcome: "blocked", restored: true });
  expect(f.run).not.toHaveBeenCalled();
  expect(f.control.restore).toHaveBeenCalledTimes(2);
});

it("keeps cancellation out of cleanup", async () => {
  const f = fixture();
  f.run.mockImplementation(async () => f.controller.abort());
  expect(await f.execute()).toEqual({ outcome: "failed", restored: true });
  expect(f.control.checkOutcome).not.toHaveBeenCalled();
});

it("does not replace a runner failure with a private reset error", async () => {
  const f = fixture();
  f.run.mockRejectedValue(new Error("runner failed"));
  f.control.restore.mockRejectedValue(new Error("private"));
  await expect(f.execute()).rejects.toThrow("runner failed");
  expect(f.control.restore).toHaveBeenCalledOnce();
});
