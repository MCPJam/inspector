import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  mockRunTasks,
  setupSuccessfulRunMocks,
  continueSetup,
  createHttpServer,
  resetPanelTest,
} from "./conformance-panel-harness";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { toast } from "@/lib/toast";
import { ConformanceTab } from "../ConformanceTab";
import { RUN_LABEL } from "../ConformancePageChrome";

beforeEach(resetPanelTest);

describe("ConformanceTab Tasks picks an older build left in browser storage", () => {
  const KEY = "mcpjam.conformance.probes.v1:alpha";
  const OLD = { "tasks-inline-result": { toolName: "custom-job" } };
  const selection = {
    protocol: [],
    apps: [],
    tasks: ["tasks-inline-result"],
    oauth: false,
  } satisfies import("@/hooks/use-conformance-run").ConformanceSelection;
  const storedPicks = () =>
    JSON.parse(window.localStorage.getItem(KEY) ?? "{}").tasksOverrides;

  beforeEach(() => {
    window.history.replaceState(null, "", "/");
    window.localStorage.setItem(KEY, JSON.stringify({ tasksOverrides: OLD }));
  });
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("keeps them when a Settings save fails", async () => {
    setupSuccessfulRunMocks();
    const error = vi.spyOn(toast, "error");
    const alpha = createHttpServer({ name: "alpha" });
    const save = vi.fn(
      async (_name: string, _selection: unknown, _inputs?: unknown) => {
        throw new Error("offline");
      },
    );
    const sharedInputs = { tasksProbe: { toolName: "shared-job" } };
    window.history.replaceState(null, "", "/conformance?run=alpha");
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        serverInputs={{ alpha: sharedInputs }}
        serverDefaults={{ alpha: selection }}
        onLoadServerDefaults={vi.fn(async () => ({
          selection,
          inputs: sharedInputs,
        }))}
        onSaveServerDefaults={save}
      />,
    );
    await waitFor(() =>
      expect(mockRunTasks).toHaveBeenCalledWith(
        "alpha",
        expect.objectContaining({
          checkOverrides: { "tasks-inline-result": { toolName: "custom-job" } },
        }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Run OAuth" }));
    await waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        "Could not save the default checks and inputs. Try again.",
      ),
    );
    expect(save.mock.calls.at(-1)?.[2]).toHaveProperty("tasksOverrides", OLD);
    expect(storedPicks()).toEqual(OLD);
    error.mockRestore();
  });

  it.each(["fails", "lands"])(
    "keeps them until a save from the setup steps lands, when the save %s",
    async (outcome) => {
      setupSuccessfulRunMocks();
      const error = vi.spyOn(toast, "error");
      const alpha = createHttpServer({ name: "alpha" });
      const save = vi.fn(
        async (_name: string, _selection: unknown, _inputs?: unknown) => {
          if (outcome === "fails") throw new Error("offline");
        },
      );
      render(
        <ConformanceTab
          server={alpha}
          servers={[alpha]}
          onSelectServer={vi.fn()}
          onLoadServerDefaults={vi.fn(async () => ({ selection, inputs: {} }))}
          onSaveServerDefaults={save}
        />,
      );
      fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
      await continueSetup();
      const run = await screen.findByRole("button", { name: RUN_LABEL });
      await waitFor(() => expect(run).toBeEnabled());
      fireEvent.click(run);
      await waitFor(() => expect(save).toHaveBeenCalled());
      expect(save.mock.calls[0]?.[2]).toHaveProperty("tasksOverrides", OLD);
      if (outcome === "fails") {
        await waitFor(() =>
          expect(error).toHaveBeenCalledWith(
            "Could not save these checks as the server's defaults. Change them in Settings to try again.",
          ),
        );
        expect(storedPicks()).toEqual(OLD);
      } else {
        await waitFor(() => expect(storedPicks()).toBeUndefined());
        expect(error).not.toHaveBeenCalledWith(
          "Could not save these checks as the server's defaults. Change them in Settings to try again.",
        );
      }
      error.mockRestore();
    },
  );

  it("runs without them once the server has its picks cleared", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    // A saved empty map: every pick was removed, so the old ones stay out.
    const sharedInputs = {
      tasksProbe: { toolName: "shared-job" },
      tasksOverrides: {},
    };
    window.history.replaceState(null, "", "/conformance?run=alpha");
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        serverInputs={{ alpha: sharedInputs }}
        serverDefaults={{ alpha: selection }}
        onLoadServerDefaults={vi.fn(async () => ({
          selection,
          inputs: sharedInputs,
        }))}
        onSaveServerDefaults={vi.fn(async () => {})}
      />,
    );
    await waitFor(() =>
      expect(mockRunTasks).toHaveBeenCalledWith(
        "alpha",
        expect.objectContaining({ toolName: "shared-job" }),
      ),
    );
    expect(mockRunTasks.mock.calls[0]?.[1]).not.toHaveProperty(
      "checkOverrides",
    );
  });
});
