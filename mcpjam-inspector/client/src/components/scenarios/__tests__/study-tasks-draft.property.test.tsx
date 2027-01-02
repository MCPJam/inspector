/**
 * Leaving a study's Settings with edited tasks must never lose them silently.
 *
 * Mounts the real Settings page, router and navigation helper. Only the
 * backend write and the sections beside Tasks are stand-ins.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  checkProperty,
  PropertyFailure,
  type Draw,
  type Property,
} from "@mcpjam/testing/property";
import { deferred } from "@mcpjam/testing/unit";
import { useSyncExternalStore, type ReactNode } from "react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsDraftProvider } from "@/components/settings/SettingsDraftProvider";
import type { ScenarioSettings } from "@/hooks/useScenarios";

const { backend } = vi.hoisted(() => ({
  backend: {
    update: (_patch: unknown): Promise<void> => Promise.resolve(),
  },
}));

vi.mock("@/hooks/useScenarios", () => ({
  useScenarioMutations: () => ({
    deleteScenario: vi.fn(),
    updateScenario: (patch: unknown) => backend.update(patch),
    rebindEnvironmentScenario: vi.fn(),
  }),
}));
vi.mock("@/hooks/useProjectEnvironments", () => ({
  useProjectEnvironment: () => null,
  useProjectEnvironments: () => [],
}));
vi.mock("@/hooks/useProjectEnvironmentsEnabled", () => ({
  useProjectEnvironmentsEnabled: () => false,
}));
vi.mock("@/components/environment-composer/use-composer-resolver", () => ({
  useComposerResolver: () => vi.fn(),
}));
// The gate has its own suite, SharedSettingsGate.test.tsx.
vi.mock("@/components/billing/SharedSettingsGate", () => ({
  SharedSettingsGate: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/scenarios/ScenarioModelEditor", () => ({
  ScenarioModelEditor: () => null,
}));
vi.mock("@/components/scenarios/ScenarioShareSection", () => ({
  ScenarioShareSection: () => null,
}));
vi.mock("@/components/scenarios/ScenarioShareEmptyPanel", () => ({
  ScenarioShareEmptyPanel: () => null,
}));
vi.mock("@/components/scenarios/ScenarioShareDialog", () => ({
  ScenarioShareDialog: () => null,
}));
vi.mock("@/components/scenarios/ScenarioUsagePanel", () => ({
  ScenarioUsagePanel: () => null,
}));
vi.mock("@/components/scenarios/findings/scenario-findings-tab", () => ({
  ScenarioFindingsTab: () => null,
}));
vi.mock("@/components/shared/usage-insights/InsightsWorkbench", () => ({
  InsightsWorkbench: () => null,
}));
vi.mock("@/hooks/useClients", () => ({
  useHost: () => ({ host: null, isLoading: false }),
}));
vi.mock("@/lib/toast", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

import { UserTestingScenarioDetail } from "../UserTestingScenarioDetail";

const STORED = "Find an invoice";
const EDITED = "Refund an invoice";
const EDIT_PATH = "/user-testing/study-1/edit";

const DRAFTS = [
  "untouched",
  "blank row",
  "edited then undone",
  "edited",
] as const;
const SAVES = ["none", "done", "late", "late and refused"] as const;
const EXITS = [
  "back to study",
  "another page",
  "browser back",
  "close tab",
] as const;
const ANSWERS = ["stay", "leave"] as const;

const settle = () => act(async () => {});
const titleField = () =>
  screen.queryByTestId<HTMLInputElement>("user-testing-settings-task-title-0");

function openSettings() {
  let stored = STORED;
  const listeners = new Set<() => void>();
  const reply = deferred();
  let refused = false;
  let writes = 0;
  const accept = (patch: unknown) => {
    const { chatUi } = patch as {
      chatUi: { surfaces: { tasks: { items: { title: string }[] } } };
    };
    stored = chatUi.surfaces.tasks.items[0]!.title;
    listeners.forEach((listener) => listener());
  };
  const useStudy = () => {
    const title = useSyncExternalStore(
      (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      () => stored,
    );
    return {
      scenarioId: "study-1",
      projectId: "project-1",
      name: "Invoices",
      hostStyle: "mcpjam",
      mode: "invited_only",
      servers: [],
      members: [],
      chatUi: { surfaces: { tasks: { items: [{ id: "task-1", title }] } } },
    } as unknown as ScenarioSettings;
  };
  const Study = ({ editMode }: { editMode: boolean }) => (
    <UserTestingScenarioDetail
      scenario={useStudy()}
      sessionCount={1}
      editMode={editMode}
      onBack={vi.fn()}
      onDeleted={vi.fn()}
    />
  );
  const router = createMemoryRouter(
    [
      { path: "/user-testing/study-1", element: <Study editMode={false} /> },
      { path: EDIT_PATH, element: <Study editMode /> },
      { path: "*", element: null },
    ],
    { initialEntries: ["/user-testing", EDIT_PATH] },
  );
  render(
    // As App mounts it: the shell's guard is off outside the settings shell.
    <SettingsDraftProvider enabled={false}>
      <RouterProvider router={router} />
    </SettingsDraftProvider>,
  );
  return {
    router,
    stored: () => stored,
    writes: () => writes,
    /** Chooses when the next write is answered, and how. */
    answerWrites(save: (typeof SAVES)[number]) {
      refused = save === "late and refused";
      backend.update = async (patch) => {
        writes++;
        if (save !== "done") await reply.promise;
        if (refused) throw new Error("refused");
        accept(patch);
      };
    },
    finishWrites: () => act(async () => reply.resolve()),
  };
}

async function interrupt(draw: Draw) {
  const draft = draw.pick(DRAFTS);
  // Save is disabled until something would change, so only an edit can save.
  const save = draft === "edited" ? draw.pick(SAVES) : "none";
  const exit = draw.pick(EXITS);
  const answer = draw.pick(ANSWERS);
  draw.note(`draft ${draft}, save ${save}, ${exit}, answer "${answer}"`);

  const asked = { confirm: 0, alert: 0, unload: 0 };
  vi.spyOn(window, "confirm").mockImplementation(() => {
    asked.confirm++;
    return answer === "leave";
  });
  vi.spyOn(window, "alert").mockImplementation(() => {
    asked.alert++;
  });
  const page = openSettings();
  await settle();

  if (draft === "blank row") {
    fireEvent.click(screen.getByTestId("user-testing-settings-task-add"));
  } else if (draft !== "untouched") {
    fireEvent.change(titleField()!, { target: { value: EDITED } });
    if (draft === "edited then undone") {
      fireEvent.change(titleField()!, { target: { value: STORED } });
    }
  }
  if (save !== "none") {
    page.answerWrites(save);
    fireEvent.click(screen.getByTestId("user-testing-tasks-save"));
    await settle();
  }

  if (exit === "back to study") {
    fireEvent.click(screen.getByTestId("user-testing-detail-back"));
  } else if (exit === "another page") {
    await act(() => page.router.navigate("/servers"));
  } else if (exit === "browser back") {
    await act(() => page.router.navigate(-1));
  } else {
    const closing = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(closing);
    if (closing.defaultPrevented) asked.unload++;
  }
  await settle();

  const left = page.router.state.location.pathname !== EDIT_PATH;
  const warned = asked.confirm + asked.alert + asked.unload > 0;
  const draftOnLeaving = titleField()?.value;
  await page.finishWrites();
  return {
    page,
    draft,
    save,
    exit,
    answer,
    asked,
    left,
    warned,
    draftOnLeaving,
  };
}

/** Edits the backend had not accepted when the person tried to leave. */
const atRisk = (draft: string, save: string) =>
  draft === "edited" && save !== "done";

function reset() {
  cleanup();
  vi.restoreAllMocks();
  backend.update = () => Promise.resolve();
}

const everyCase = { everyCase: true, maxCases: 60 } as const;

/**
 * For `it.fails`, which accepts any error: a broken page setup must not pass
 * for the known failure, so only the named rule breaking counts as one. Swap
 * it for `checkProperty` with the fix: it hides every other rule breaking.
 */
async function knownToBreak(rule: string, property: Property) {
  try {
    await checkProperty(property, everyCase);
  } catch (error) {
    if (error instanceof PropertyFailure && error.rule === rule) throw error;
  }
}

describe("leaving a study's Settings with edited tasks", () => {
  afterEach(reset);

  // Known failure (PP-447): Tasks knows it has edits but never warns.
  it.fails("warns, or keeps the edit", async () => {
    await knownToBreak("the edit was lost silently", async (draw) => {
      reset();
      const run = await interrupt(draw);
      if (!atRisk(run.draft, run.save)) draw.skip();
      if (run.warned) return;
      // A closed tab keeps nothing it did not already send.
      if (run.exit === "close tab") return "the tab closed without a warning";
      if (run.page.stored() === EDITED) return;
      await act(() => run.page.router.navigate(EDIT_PATH));
      if (titleField()?.value !== EDITED) return "the edit was lost silently";
    });
  });

  // Known failure (PP-447): there is no question to answer yet.
  it.fails("does what the person answers", async () => {
    await knownToBreak("asked 0 times", async (draw) => {
      reset();
      const run = await interrupt(draw);
      if (!atRisk(run.draft, run.save) || run.exit === "close tab") draw.skip();
      if (run.save === "none" && run.asked.confirm !== 1) {
        return `asked ${run.asked.confirm} times`;
      }
      const stays = run.save !== "none" || run.answer === "stay";
      if (stays && run.left) return "left although the edit was held";
      if (!stays && !run.left) return "stayed after the person chose to leave";
      if (stays && run.draftOnLeaving !== EDITED)
        return "staying lost the edit";
    });
  });

  it("never warns when there is nothing to lose", async () => {
    const report = await checkProperty(async (draw) => {
      reset();
      const run = await interrupt(draw);
      if (atRisk(run.draft, run.save)) draw.skip();
      draw.saw(run.draft);
      if (run.warned) return "warned about nothing";
      if (run.exit !== "close tab" && !run.left) return "could not leave";
    }, everyCase);
    expect(report.saw).toEqual({
      untouched: 8,
      "blank row": 8,
      "edited then undone": 8,
      edited: 8,
    });
  });

  it("stores a save once, and a refused or unsent one never", async () => {
    const report = await checkProperty(async (draw) => {
      reset();
      const { page, save } = await interrupt(draw);
      draw.saw(save);
      if (page.writes() !== (save === "none" ? 0 : 1))
        return "wrong number of writes";
      const expected = save === "done" || save === "late" ? EDITED : STORED;
      if (page.stored() !== expected) return `stored "${page.stored()}"`;
    }, everyCase);
    expect(report.saw).toEqual({
      none: 32,
      done: 8,
      late: 8,
      "late and refused": 8,
    });
  });
});
