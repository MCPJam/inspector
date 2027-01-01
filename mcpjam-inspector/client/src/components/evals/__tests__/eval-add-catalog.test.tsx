import { expect, it, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { afterEach } from "vitest";
import { ADD_SECTIONS, EVAL_ADD_CATALOG } from "../eval-add-catalog";
import {
  ASSERTION_STAGE,
  EVALUATOR_PRESENTATION_GROUP,
  USER_VALUE_STAGE_LABELS,
  USER_VALUE_STAGES,
} from "@mcpjam/sdk/contract";
import {
  PREDICATE_KIND_LABELS,
  UNOFFERED_ASSERTION_KINDS,
  blankPredicate,
} from "@/shared/predicate-kinds";
import { WIDGET_ASSERTION_LABELS } from "@/shared/steps";
import { EvalAddDrawer } from "@/components/evaluate/case-spine/assertion-drawer";
vi.mock("posthog-js/react", () => ({ useFeatureFlagEnabled: () => false }));
afterEach(cleanup);
it("offers both matching assertions only in case authoring", () => {
  const onSelect = vi.fn();
  const { unmount } = render(<EvalAddDrawer onSelect={onSelect} />);
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(screen.queryByTestId("add-step-item-route:noTools")).toBeNull();
  unmount();
  render(<EvalAddDrawer onSelect={onSelect} allowRouteChecks />);
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  for (const kind of ["noTools", "exactOrder"]) {
    const item = screen.getByTestId(`add-step-item-route:${kind}`);
    expect(
      screen.getByRole("region", { name: "Assertions · Selection" }),
    ).toContainElement(item);
    expect(item).toHaveTextContent("After the run");
  }
  fireEvent.click(screen.getByTestId("add-step-item-route:exactOrder"));
  expect(onSelect).toHaveBeenCalledWith({
    kind: "route-check",
    routeKind: "exactOrder",
  });
});
it("keeps the historical Prompt and Interact menu with the Paper action styling", () => {
  render(<EvalAddDrawer onSelect={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  const actions = screen.getByRole("region", { name: "Actions" });
  expect(
    EVAL_ADD_CATALOG.filter((entry) => entry.choice.kind === "step").map(
      (entry) => entry.label,
    ),
  ).toEqual(["User prompt", "Interact", "Call tool", "Agent step"]);
  // The Agent step is in the catalog, but only the steps editor offers it.
  expect(screen.queryByTestId("add-step-item-agent")).toBeNull();
  for (const key of ["prompt", "interact"]) {
    const item = screen.getByTestId(`add-step-item-${key}`);
    expect(actions).toContainElement(item);
    expect(item).toHaveTextContent("After an action");
    expect(item.querySelector("svg")).toHaveClass("text-info");
  }
});
it("covers every predicate, widget assertion and action once, each with an icon", () => {
  expect(EVAL_ADD_CATALOG).toHaveLength(49);
  expect(new Set(EVAL_ADD_CATALOG.map((e) => e.key)).size).toBe(49);
  expect(
    EVAL_ADD_CATALOG.filter((e) => e.choice.kind === "check")
      .map((e) => e.key)
      .sort(),
  ).toEqual(
    Object.keys(PREDICATE_KIND_LABELS)
      .filter((k) => !UNOFFERED_ASSERTION_KINDS.has(k as never))
      .map((k) => `check:${k}`)
      .sort(),
  );
  expect(
    EVAL_ADD_CATALOG.filter((e) => e.choice.kind === "widget-check")
      .map((e) => e.key)
      .sort(),
  ).toEqual(
    Object.keys(WIDGET_ASSERTION_LABELS)
      .filter((k) => k !== "viewToolReturned")
      .map((k) => `widget:${k}`)
      .sort(),
  );
  for (const entry of EVAL_ADD_CATALOG) expect(entry.Icon).toBeTruthy();
  expect(EVAL_ADD_CATALOG.filter((e) => e.scope === "whole-run")).toHaveLength(
    22,
  );
  for (const entry of EVAL_ADD_CATALOG.filter((e) => e.advisory)) {
    if (entry.choice.kind === "check")
      expect(blankPredicate(entry.choice.predicateKind).role).toBe("advisory");
  }
});
it("leaves out the App view checks until their editors exist", () => {
  const keys = EVAL_ADD_CATALOG.map((entry) => entry.key);
  expect(keys).not.toContain("check:viewContextSent");
  expect(keys).not.toContain("widget:viewToolReturned");
});
it("files every assertion under the chain stage the contract reports it at", () => {
  // The heading a reader picks an assertion from must be the heading its
  // evidence appears under on the run page. `ASSERTION_STAGE` is the contract
  // for that; budgets are the one presentation group it carries. Sections run
  // in chain order so the drawer reads like the funnel.
  const stageSection = (stage: keyof typeof USER_VALUE_STAGE_LABELS) =>
    `Assertions · ${USER_VALUE_STAGE_LABELS[stage]}`;
  expect(ADD_SECTIONS).toEqual([
    "Actions",
    ...USER_VALUE_STAGES.filter((stage) => stage !== "connection").map(
      stageSection,
    ),
    "Assertions · Budgets",
  ]);
  for (const entry of EVAL_ADD_CATALOG) {
    if (entry.choice.kind === "step") {
      expect(entry.section).toBe("Actions");
      continue;
    }
    if (entry.choice.kind === "route-check") {
      expect(entry.section).toBe(stageSection("selection"));
      continue;
    }
    if (entry.choice.kind !== "check") {
      // Widget assertions and the expected outcome grade what the person saw.
      expect(entry.section).toBe(stageSection("userValue"));
      continue;
    }
    const kind = entry.choice.predicateKind;
    expect(entry.section, kind).toBe(
      EVALUATOR_PRESENTATION_GROUP[kind] === "budget"
        ? "Assertions · Budgets"
        : stageSection(ASSERTION_STAGE[kind]),
    );
  }
  expect(ADD_SECTIONS.join(" ")).not.toMatch(/check|observation|limit/i);
});
it("shows all sections and retains unsupported entries in search without allowing selection", () => {
  const onSelect = vi.fn();
  render(
    <EvalAddDrawer
      onSelect={onSelect}
      authorableKinds={["responseContains", "widgetRendered"]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect(screen.getAllByRole("region")).toHaveLength(7);
  expect(
    screen.getByTestId("add-step-item-check:widgetRendered"),
  ).toBeDisabled();
  expect(
    screen.getByTestId("add-step-item-widget:widgetToolCalled"),
  ).toBeEnabled();
  fireEvent.change(screen.getByLabelText("Filter steps and assertions"), {
    target: { value: "schema" },
  });
  const unsupported = screen.getByTestId(
    "add-step-item-check:toolResultMatchesSchema",
  );
  expect(unsupported).toBeDisabled();
  fireEvent.click(unsupported);
  expect(onSelect).not.toHaveBeenCalled();
});
