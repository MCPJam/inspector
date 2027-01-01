import { useReducer } from "react";
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  initSuiteSettingsDraft,
  readSuiteSettingsValues,
  suiteSettingsReducer,
  toUpdateArgs,
} from "../../suite-settings-draft";
import type { EvalSuite } from "../../types";
import { codeGradingGate, type CodeGradingGate } from "../code-grading-flags";
import { GradingRow } from "../grading-row";
import { SetupCleanupRow } from "../setup-cleanup-row";
import {
  findScriptEditor,
  readScript,
  writeScript,
} from "./script-editor-driver";

vi.mock("@/lib/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/config")>()),
  HOSTED_MODE: false,
}));

const ON = codeGradingGate(true, { enabled: true });
const OFF = codeGradingGate(false, undefined);

function suiteWith(patch: Partial<EvalSuite> = {}): EvalSuite {
  return {
    _id: "suite-1",
    createdBy: "u",
    name: "Invoices MCP",
    description: "",
    configRevision: "r",
    environment: { servers: [] },
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

/** Both rows over one real draft, with the save's arguments on screen. */
function Sheet({
  suite,
  scriptsGate = ON,
  gradingGate = ON,
  runRefusal,
  locked,
}: {
  suite: EvalSuite;
  scriptsGate?: CodeGradingGate;
  gradingGate?: CodeGradingGate;
  runRefusal?: string;
  locked?: boolean;
}) {
  const [draft, dispatch] = useReducer(suiteSettingsReducer, suite, (s) =>
    initSuiteSettingsDraft({
      suiteId: s._id,
      values: readSuiteSettingsValues(s),
    }),
  );
  return (
    <>
      <SetupCleanupRow
        suite={suite}
        draft={draft}
        dispatch={dispatch}
        gate={scriptsGate}
        locked={locked}
        runRefusal={runRefusal}
      />
      <GradingRow draft={draft} dispatch={dispatch} gate={gradingGate} />
      <pre data-testid="save-args">
        {JSON.stringify(toUpdateArgs(draft, suite._id))}
      </pre>
    </>
  );
}

function saveArgs(): Record<string, unknown> {
  return JSON.parse(screen.getByTestId("save-args").textContent ?? "{}");
}

describe("Setup and cleanup scripts, with its flag on", () => {
  const point = (name: string) => screen.getByRole("button", { name });

  it("maps the run in order, with nothing added yet", async () => {
    render(<Sheet suite={suiteWith()} />);
    const map = screen.getByRole("group", {
      name: "Scripts in the order they run",
    });
    expect(
      within(map)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "Before the run, no script",
      "Before each iteration, no script",
      "After each iteration, no script",
      "After the run, no script",
    ]);
    expect(map).toHaveTextContent(
      "Run startsSet upEvery iterationSet upAgentClean upRun endsClean up",
    );
    const editor = await findScriptEditor("Before each iteration");
    expect(editor).toHaveAccessibleDescription(
      "If it fails, the iteration is left out of the pass rate.",
    );
    expect(screen.getAllByRole("textbox", { name: /iteration|run/ })).toEqual([
      editor,
    ]);
  });

  it("opens on the first stored script and keeps edits while moving around", async () => {
    const user = userEvent.setup();
    const stored = { iterationCleanup: "rm -rf out", runCleanup: "drop-db" };
    render(<Sheet suite={suiteWith({ scripts: stored })} />);
    expect(point("After each iteration, has a script")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(await readScript("After each iteration")).toBe("rm -rf out");
    await writeScript("After each iteration", "rm -rf out tmp");
    await user.click(point("Before the run, no script"));
    await writeScript("Before the run", "seed");
    await user.click(point("After each iteration, has a script, unsaved"));
    expect(await readScript("After each iteration")).toBe("rm -rf out tmp");
    // The save replaces the whole object, so it carries every script.
    expect(saveArgs().scripts).toEqual({
      runSetup: "seed",
      iterationCleanup: "rm -rf out tmp",
      runCleanup: "drop-db",
    });
  });

  it("starts the setup and cleanup examples from the same name", async () => {
    const user = userEvent.setup();
    render(<Sheet suite={suiteWith()} />);
    for (const title of [
      "Before the run",
      "Before each iteration",
      "After each iteration",
      "After the run",
    ]) {
      await user.click(point(`${title}, no script`));
      await findScriptEditor(title);
      await user.click(point("Use an example"));
      expect(await findScriptEditor(title)).toHaveFocus();
      expect(screen.queryByRole("button", { name: "Use an example" })).toBeNull();
    }
    const scripts = saveArgs().scripts as Record<string, string>;
    const account = (script: string) => /^account=.*$/m.exec(script)?.[0];
    expect(account(scripts.runSetup)).toBe('account="test-$MCPJAM_RUN_ID"');
    expect(account(scripts.runCleanup)).toBe(account(scripts.runSetup));
    expect(account(scripts.iterationSetup)).toBe(
      'account="test-$MCPJAM_ITERATION_ID"',
    );
    expect(account(scripts.iterationCleanup)).toBe(
      account(scripts.iterationSetup),
    );
  });

  it("removes a script and can undo it", async () => {
    const user = userEvent.setup();
    render(<Sheet suite={suiteWith({ scripts: { runSetup: "seed" } })} />);
    await findScriptEditor("Before the run");
    await user.click(point("Remove script: Before the run"));
    expect(saveArgs().scripts).toBeNull();
    expect(await findScriptEditor("Before the run")).toHaveFocus();
    await user.click(point("Undo removing the script: Before the run"));
    expect(await readScript("Before the run")).toBe("seed");
    expect(saveArgs()).toEqual({ suiteId: "suite-1" });
  });

  it("gives back unsaved edits when a removal is undone", async () => {
    const user = userEvent.setup();
    render(<Sheet suite={suiteWith({ scripts: { runSetup: "seed" } })} />);
    await writeScript("Before the run", "seed --fast");
    await user.click(point("Remove script: Before the run"));
    await user.click(point("Undo removing the script: Before the run"));
    expect(await readScript("Before the run")).toBe("seed --fast");

    await user.click(point("After the run, no script"));
    await writeScript("After the run", "drop-db");
    await user.click(point("Remove script: After the run"));
    await user.click(point("Undo removing the script: After the run"));
    expect(saveArgs().scripts).toEqual({
      runSetup: "seed --fast",
      runCleanup: "drop-db",
    });
  });

  it("flags an oversized script in its editor and on the map", async () => {
    render(
      <Sheet
        suite={suiteWith({ scripts: { runSetup: "a".repeat(70_000) } })}
      />,
    );
    expect(await findScriptEditor("Before the run")).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This script is 69 KB. A script can be at most 64 KB.",
    );
    expect(point("Before the run, script too large")).toBeVisible();
  });

  it("shows every stored script, and only those, when the suite is locked", async () => {
    render(
      <Sheet
        suite={suiteWith({
          scripts: { runSetup: "seed", iterationCleanup: "clean" },
        })}
        locked
      />,
    );
    for (const title of ["Before the run", "After each iteration"]) {
      expect(await findScriptEditor(title)).toHaveAttribute(
        "aria-readonly",
        "true",
      );
    }
    expect(screen.queryByText("Before each iteration")).toBeNull();
    expect(screen.queryByText("After the run")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove script/ })).toBeNull();
  });

  it("describes stored scripts in a locked suite without offering removal", () => {
    render(
      <Sheet
        suite={suiteWith({ scripts: { runSetup: "echo seed" } })}
        scriptsGate={OFF}
        locked
      />,
    );
    expect(
      screen.getByText("Not enabled for this organization. These scripts still run."),
    ).toBeVisible();
    expect(screen.queryByText(/you can remove them/)).toBeNull();
    expect(screen.queryByRole("button", { name: /^Remove script/ })).toBeNull();
  });

  it("says why Run is off and links to MCPJam when this inspector can't run them", () => {
    render(
      <Sheet
        suite={suiteWith({ scripts: { runSetup: "seed" } })}
        runRefusal="This suite has setup and cleanup scripts, but this inspector can't run MCPJam cloud sandboxes."
      />,
    );
    const notice = screen.getByTestId("suite-scripts-cloud-unreachable");
    expect(notice).toHaveTextContent("can't run MCPJam cloud sandboxes");
    expect(
      screen.getByRole("link", { name: "Open on MCPJam" }),
    ).toHaveAttribute("href", expect.stringContaining("suite-1"));
  });
});

describe("Setup and cleanup scripts, with its flag off", () => {
  it("shows stored scripts read-only and can still clear them", async () => {
    const user = userEvent.setup();
    render(
      <Sheet
        suite={suiteWith({ scripts: { iterationSetup: "reset-db" } })}
        scriptsGate={OFF}
      />,
    );
    expect(await findScriptEditor("Before each iteration")).toHaveAttribute(
      "aria-readonly",
      "true",
    );
    expect(screen.queryByText("Before the run")).toBeNull();
    expect(
      screen.getByText(
        "Not enabled for this organization. These scripts still run, and you can remove them.",
      ),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", {
        name: "Remove script: Before each iteration",
      }),
    );
    expect(saveArgs()).toEqual({ suiteId: "suite-1", scripts: null });
    // Removed, the row stays so the change can be saved, undone or discarded.
    expect(screen.getByText("Unsaved")).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: "Undo removing the script: Before each iteration",
      }),
    ).toBeVisible();
    expect(
      screen.queryByRole("textbox", { name: "Before each iteration" }),
    ).not.toBeInTheDocument();
  });

  it("has no row when the suite holds no scripts", () => {
    render(<Sheet suite={suiteWith()} scriptsGate={OFF} gradingGate={OFF} />);
    expect(document.querySelector('[data-setting-key="scripts"]')).toBeNull();
    expect(document.querySelector('[data-setting-key="grading"]')).toBeNull();
  });

  it("explains a capability refusal to someone who has the flag", () => {
    render(
      <Sheet
        suite={suiteWith()}
        scriptsGate={codeGradingGate(true, {
          enabled: false,
          reason: "flag_false",
        })}
      />,
    );
    expect(
      screen.getByText("Not enabled for this organization."),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("textbox", { name: "Before the run" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add script/ })).toBeNull();
  });
});

describe("Grading", () => {
  it("saves declared files and the network through the draft", async () => {
    const user = userEvent.setup();
    render(<Sheet suite={suiteWith()} />);
    const files = screen.getByRole("textbox", { name: "Files to copy" });
    await user.type(
      files,
      "/home/user/app/report.json{Enter}/home/user/app/out ",
    );
    await user.click(screen.getByRole("switch", { name: "Network" }));
    expect(
      screen.getByText("Evaluators can reach the web."),
    ).toBeInTheDocument();
    expect(saveArgs().grading).toEqual({
      files: ["/home/user/app/report.json", "/home/user/app/out"],
      network: "web",
    });
  });

  it("hints at a path the platform would refuse", async () => {
    const user = userEvent.setup();
    render(<Sheet suite={suiteWith()} />);
    const files = screen.getByRole("textbox", { name: "Files to copy" });
    await user.type(files, "/etc/passwd");
    expect(files).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "/etc/passwd must start with /home/user/.",
    );
  });

  it("reads off by default", () => {
    render(<Sheet suite={suiteWith()} />);
    expect(screen.getByRole("switch", { name: "Network" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(
      screen.getByText("Evaluators can't reach the network."),
    ).toBeInTheDocument();
  });

  it("with its flag off, shows stored settings read-only and can still clear them", async () => {
    const user = userEvent.setup();
    render(
      <Sheet
        suite={suiteWith({
          grading: { files: ["/home/user/app/report.json"], network: "web" },
        })}
        gradingGate={OFF}
      />,
    );
    expect(
      screen.getByRole("textbox", { name: "Files to copy" }),
    ).toHaveAttribute("readonly");
    const network = screen.getByRole("switch", { name: "Network" });
    await user.click(network);
    expect(network).toBeDisabled();
    await user.click(
      screen.getByRole("button", { name: "Remove the files to copy" }),
    );
    expect(saveArgs()).toEqual({ suiteId: "suite-1", grading: null });
  });
});
