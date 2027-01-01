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
  it("guides authors through all four scripts and reviews their draft in execution order", async () => {
    const user = userEvent.setup();
    render(<Sheet suite={suiteWith()} />);
    expect(
      screen.getByRole("heading", { name: "Setup and cleanup scripts" }),
    ).toBeVisible();
    expect(
      screen.getByText(
        "Use Bash to prepare test data and clean it up. Scripts run in an MCPJam cloud sandbox. Setup scripts have a 5-minute limit. Cleanup scripts have a 2-minute limit.",
        { selector: "p" },
      ),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "About Setup and cleanup scripts" }),
    ).toBeVisible();

    const scripts = {
      runSetup: "echo run-start",
      iterationSetup: "echo iteration-start",
      iterationCleanup: "echo iteration-end",
      runCleanup: "echo run-end",
    };
    const fieldScripts = [
      ["Prepare the run", scripts.runSetup],
      ["Prepare each iteration", scripts.iterationSetup],
      ["Clean up each iteration", scripts.iterationCleanup],
      ["Clean up after the run", scripts.runCleanup],
    ] as const;
    expect(saveArgs()).toEqual({ suiteId: "suite-1" });
    expect(
      screen.queryByRole("button", { name: /^(Add script|Clear script)/ }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    for (const [index, [name, script]] of fieldScripts.entries()) {
      const panel = within(screen.getByRole("group", { name, exact: true }));
      expect(panel.getAllByRole("textbox")).toHaveLength(1);
      const field = panel.getByRole("textbox", { name });
      expect(field).toHaveValue("");
      expect(field).toHaveAttribute("placeholder", expect.stringMatching(/^# /));
      if (name === "Prepare each iteration") {
        expect(field).toHaveAccessibleDescription(
          "Runs before the agent starts. If it fails, the iteration is left out of the pass rate.",
        );
      }
      if (name === "Clean up each iteration") {
        expect(field).toHaveAccessibleDescription(
          "Runs after the agent and any code evaluators. If it fails, the iteration shows a warning.",
        );
      }
      await user.type(field, script);
      await user.click(
        screen.getByRole("button", {
          name: index === 3 ? "Review scripts" : "Next step",
        }),
      );
    }
    const review = screen.getByRole("group", { name: "Review scripts" });
    expect(review).toHaveFocus();
    expect(within(review).getAllByText("Configured")).toHaveLength(4);
    expect(
      within(review).getAllByRole("button", { name: /^Edit script:/ }),
    ).toEqual(
      fieldScripts.map(([name]) =>
        within(review).getByRole("button", { name: `Edit script: ${name}` }),
      ),
    );
    expect(saveArgs()).toEqual({ suiteId: "suite-1", scripts });
    await user.click(
      within(review).getByRole("button", {
        name: "Edit script: Prepare each iteration",
      }),
    );
    expect(
      screen.getByRole("textbox", { name: "Prepare each iteration" }),
    ).toHaveValue(scripts.iterationSetup);
  });

  it("inserts only the example the author chooses and leaves other steps optional", async () => {
    const user = userEvent.setup();
    render(
      <Sheet suite={suiteWith({ scripts: { runCleanup: "echo existing" } })} />,
    );
    const phase = screen.getByRole("button", { name: "Iteration setup" });
    await user.click(phase);
    expect(phase).toHaveAttribute("aria-current", "step");
    expect(screen.getByText("echo 'case:start'")).toBeVisible();
    const field = screen.getByRole("textbox", { name: "Prepare each iteration" });
    expect(field).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Insert example" }));
    expect(field).toHaveFocus();
    expect(field).toHaveValue("echo 'case:start'");
    expect(screen.queryByRole("button", { name: "Insert example" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Run cleanup" }));
    expect(screen.getByText("echo 'suite:end'")).toBeVisible();
    expect(
      screen.getByRole("textbox", { name: "Clean up after the run" }),
    ).toHaveValue("echo existing");
    expect(screen.queryByRole("button", { name: "Insert example" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Review scripts" }));
    expect(screen.getAllByText("No script")).toHaveLength(2);
    expect(saveArgs()).toEqual({
      suiteId: "suite-1",
      scripts: {
        iterationSetup: "echo 'case:start'",
        runCleanup: "echo existing",
      },
    });
  });

  it("keeps a cleared slot visible without saving a script for it", async () => {
    const user = userEvent.setup();
    render(<Sheet suite={suiteWith()} />);
    await user.click(screen.getByRole("button", { name: "Run cleanup" }));
    const field = screen.getByRole("textbox", {
      name: "Clean up after the run",
    });
    await user.type(field, "echo done");
    await user.clear(field);
    expect(field).toBeVisible();
    expect(field).toHaveFocus();
    expect(field).toHaveValue("");
    expect(saveArgs()).toEqual({ suiteId: "suite-1" });
    await user.type(field, "   ");
    expect(saveArgs()).toEqual({ suiteId: "suite-1", scripts: null });
  });

  it("sends every script whenever one changes, since the object is replaced", async () => {
    const user = userEvent.setup();
    render(
      <Sheet
        suite={suiteWith({
          scripts: { runSetup: "seed", iterationCleanup: "rm -rf out" },
        })}
      />,
    );
    const setup = screen.getByRole("textbox", { name: "Prepare the run" });
    await user.type(setup, " --fast");
    expect(saveArgs().scripts).toEqual({
      runSetup: "seed --fast",
      iterationCleanup: "rm -rf out",
    });
    await user.clear(setup);
    expect(saveArgs().scripts).toEqual({ iterationCleanup: "rm -rf out" });
    await user.click(screen.getByRole("button", { name: "Iteration cleanup" }));
    await user.clear(
      screen.getByRole("textbox", { name: "Clean up each iteration" }),
    );
    expect(saveArgs().scripts).toBeNull();
  });

  it("flags oversized scripts in both their editor and the review", async () => {
    const user = userEvent.setup();
    render(
      <Sheet
        suite={suiteWith({ scripts: { runSetup: "a".repeat(70_000) } })}
      />,
    );
    const field = screen.getByRole("textbox", {
      name: "Prepare the run",
    });
    expect(field.className).toContain("font-code");
    expect(field.className).toContain("[font-variant-ligatures:none]");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This script is 69 KB. A script can be at most 64 KB.",
    );
    await user.click(screen.getByRole("button", { name: "Review", exact: true }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This script is 69 KB. A script can be at most 64 KB.",
    );
  });

  it("shows stored scripts together when the suite is locked", () => {
    render(
      <Sheet
        suite={suiteWith({
          scripts: { runSetup: "seed", iterationCleanup: "clean" },
        })}
        locked
      />,
    );
    expect(
      screen.getByRole("textbox", { name: "Prepare the run" }),
    ).toHaveAttribute("readonly");
    expect(
      screen.getByRole("textbox", { name: "Clean up each iteration" }),
    ).toHaveAttribute("readonly");
    expect(screen.queryByRole("list", { name: "Script setup steps" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Clear script/ })).toBeNull();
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
    expect(screen.queryByRole("button", { name: /^Clear script/ })).toBeNull();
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
    const field = screen.getByRole("textbox", {
      name: "Prepare each iteration",
    });
    expect(field).toHaveAttribute("readonly");
    expect(
      screen.queryByRole("textbox", { name: "Prepare the run" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add script/ })).toBeNull();
    expect(
      screen.getByText(
        "Not enabled for this organization. These scripts still run, and you can remove them.",
      ),
    ).toBeInTheDocument();
    await user.type(field, "more");
    expect(saveArgs()).toEqual({ suiteId: "suite-1" });
    await user.click(
      screen.getByRole("button", {
        name: "Clear script: Prepare each iteration",
      }),
    );
    expect(saveArgs()).toEqual({ suiteId: "suite-1", scripts: null });
    expect(
      screen.queryByRole("textbox", { name: "Prepare each iteration" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText("Prepare each iteration").parentElement,
    ).toHaveTextContent("Unsaved");
    // Removed, the row stays so the change can be saved or discarded.
    expect(
      document.querySelector('[data-setting-key="scripts"]'),
    ).not.toBeNull();
  });

  it("has no row when the suite holds no scripts", () => {
    render(<Sheet suite={suiteWith()} scriptsGate={OFF} gradingGate={OFF} />);
    expect(document.querySelector('[data-setting-key="scripts"]')).toBeNull();
    expect(document.querySelector('[data-setting-key="grading"]')).toBeNull();
  });

  it("omits the iteration group when only a run script is stored", () => {
    render(
      <Sheet
        suite={suiteWith({ scripts: { runSetup: "seed" } })}
        scriptsGate={OFF}
      />,
    );
    expect(screen.getByRole("textbox", { name: "Prepare the run" })).toBeVisible();
    expect(
      screen.queryByRole("group", { name: "For each iteration" }),
    ).not.toBeInTheDocument();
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
      screen.queryByRole("textbox", { name: "Prepare the run" }),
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
