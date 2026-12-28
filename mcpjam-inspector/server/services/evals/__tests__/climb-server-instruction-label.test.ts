import { ConvexHttpClient } from "convex/browser";
import { describe, expect, it, vi } from "vitest";
import { readClimbServerInstructionLabel } from "../climb-server-instruction-label.js";

const mapping = {
  baselineRunId: "original",
  serverId: "original-server",
  mockServerId: "mock",
};

function frozenRun(serverBindings: unknown) {
  return { configSnapshot: { environment: { serverBindings } } };
}

describe("readClimbServerInstructionLabel", () => {
  it("uses the original ID and frozen name alongside other server bindings", async () => {
    const client = new ConvexHttpClient("https://fixture.test");
    const query = vi.spyOn(client, "query").mockResolvedValue(
      frozenRun([
        { projectServerId: "second-server", serverName: "Second server" },
        { projectServerId: mapping.serverId, serverName: "Original (saved label)" },
        { projectServerId: mapping.mockServerId, serverName: "Renamed mock" },
      ]),
    );

    await expect(readClimbServerInstructionLabel(client, mapping)).resolves.toEqual({
      serverId: mapping.mockServerId,
      label: "Original (saved label)",
    });
    expect(query.mock.calls[0][1]).toEqual({ runId: mapping.baselineRunId });
  });

  it("reads legacy workspace bindings by their stored ID", async () => {
    const client = new ConvexHttpClient("https://fixture.test");
    vi.spyOn(client, "query").mockResolvedValue(
      frozenRun([{ workspaceServerId: mapping.serverId, serverName: "Legacy" }]),
    );

    await expect(readClimbServerInstructionLabel(client, mapping)).resolves.toEqual({
      serverId: mapping.mockServerId,
      label: "Legacy",
    });
  });

  it.each([
    { reason: "missing run", run: null },
    { reason: "missing bindings", run: frozenRun(undefined) },
    { reason: "wrong ID", run: frozenRun([{ projectServerId: "different", serverName: "Original" }]) },
    { reason: "blank name", run: frozenRun([{ projectServerId: mapping.serverId, serverName: " " }]) },
    { reason: "ambiguous binding", run: frozenRun([
      { projectServerId: mapping.serverId, serverName: "Original" },
      { projectServerId: mapping.serverId, serverName: "Other" },
    ]) },
  ])("keeps legacy prompt naming with $reason", async ({ run }) => {
    const client = new ConvexHttpClient("https://fixture.test");
    vi.spyOn(client, "query").mockResolvedValue(run);

    await expect(readClimbServerInstructionLabel(client, mapping)).resolves.toBeUndefined();
  });

  it("keeps legacy prompt naming when the authorized read is refused", async () => {
    const client = new ConvexHttpClient("https://fixture.test");
    vi.spyOn(client, "query").mockRejectedValue(new Error("Run unavailable"));

    await expect(readClimbServerInstructionLabel(client, mapping)).resolves.toBeUndefined();
  });
});
