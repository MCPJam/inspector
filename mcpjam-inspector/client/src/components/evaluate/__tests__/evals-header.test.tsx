import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import { EvalsHeader, EvaluateLandingHeader } from "../evals-header";

describe("EvalsHeader", () => {
  it("offers run setup and creation actions on Runs", async () => {
    const user = userEvent.setup();
    const setup = vi.fn(),
      create = vi.fn(),
      add = vi.fn();
    render(
      <EvalsHeader
        landingView="runs"
        onSetupRun={setup}
        onCreateSuite={create}
        onAddCase={add}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Run" }));
    expect(setup).toHaveBeenCalledOnce();
    await user.click(
      screen.getByRole("button", { name: "More evaluate actions" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Create suite" }));
    expect(create).toHaveBeenCalledOnce();
    // A case belongs to a suite, and the runs list names none.
    await user.click(
      screen.getByRole("button", { name: "More evaluate actions" }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Add test case" }),
    ).toBeNull();
  });

  it("defaults to Create suite on Suites, with the case action beside it", async () => {
    const user = userEvent.setup();
    const create = vi.fn(),
      setup = vi.fn(),
      add = vi.fn();
    render(
      <EvalsHeader
        landingView="suites"
        onCreateSuite={create}
        onSetupRun={setup}
        onAddCase={add}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Create suite" }));
    expect(create).toHaveBeenCalledOnce();
    await user.click(
      screen.getByRole("button", { name: "More evaluate actions" }),
    );
    // Setting up a run is the Runs landing's job, not a second offer here.
    expect(screen.queryByRole("menuitem", { name: "Set up run" })).toBeNull();
    await user.click(screen.getByRole("menuitem", { name: "Add test case" }));
    expect(add).toHaveBeenCalledOnce();
    expect(setup).not.toHaveBeenCalled();
  });

  it("keeps the case trail when suite evaluators open from a case", () => {
    const toCase = vi.fn();
    const toCaseEvaluators = vi.fn();
    render(
      <EvalsHeader
        parentCrumb={{ label: "Amazon", onClick: vi.fn() }}
        detailCrumb={[
          { label: "Test Case Evaluators", onClick: toCaseEvaluators },
          { label: "Suite settings" },
        ]}
        onCurrentCrumbClick={toCase}
      >
        Case 1 — Search coffee
      </EvalsHeader>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Case 1 — Search coffee" }),
    );
    expect(toCase).toHaveBeenCalledOnce();
    fireEvent.click(
      screen.getByRole("button", { name: "Test Case Evaluators" }),
    );
    expect(toCaseEvaluators).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("link", {
        name: "Suite settings",
        current: "page",
      }),
    ).toBeInTheDocument();
  });

  it("links back to the case from the Test Case Evaluators breadcrumb", () => {
    const back = vi.fn();
    render(
      <EvalsHeader
        parentCrumb={{ label: "Suite", onClick: vi.fn() }}
        detailCrumb={{ label: "Test Case Evaluators" }}
        onCurrentCrumbClick={back}
      >
        Case title
      </EvalsHeader>,
    );
    const caseLink = screen.getByRole("button", { name: "Case title" });
    expect(caseLink).toBeEnabled();
    fireEvent.click(caseLink);
    expect(back).toHaveBeenCalledOnce();
    expect(
      screen.getByRole("link", {
        name: "Test Case Evaluators",
        current: "page",
      }),
    ).toBeInTheDocument();
  });

  it("renders the Evaluate landing chrome and wires Create suite", () => {
    const onCreateSuite = vi.fn();
    render(<EvalsHeader onCreateSuite={onCreateSuite} />);

    const header = screen.getByTestId("evals-header");
    expect(header).toBeTruthy();
    // Same chrome as Swarm / User Testing: page surface, faint header rule.
    expect(header.className).not.toMatch(/bg-muted/);
    expect(header.className).toMatch(/border-b/);
    expect(screen.getByRole("heading", { name: "Evaluate" })).toBeTruthy();
    expect(
      screen.getByText(
        "Build a durable test suite from the prompts you already run by hand and automatically measure performance over time.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^suites$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^runs$/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^create suite$/i }));
    expect(onCreateSuite).toHaveBeenCalledTimes(1);
  });

  it("renders Suites and Runs tabs on the landing and switches the active view", () => {
    const onLandingViewChange = vi.fn();
    render(
      <EvalsHeader
        onCreateSuite={vi.fn()}
        landingView="suites"
        onLandingViewChange={onLandingViewChange}
      />,
    );

    const row = screen.getByTestId("evals-header-title-row");
    const suites = screen.getByRole("button", { name: /^suites$/i });
    const runs = screen.getByRole("button", { name: /^overview$/i });
    expect(row).toContainElement(
      screen.getByRole("heading", { name: "Evaluate" }),
    );
    expect(row).toContainElement(screen.getByTestId("evals-header-title-rule"));
    expect(row).toContainElement(suites);
    expect(row).toContainElement(runs);
    expect(
      screen.getByRole("navigation", { name: "Evaluate view" }).className,
    ).toMatch(/min-h-8/);
    expect(suites).toHaveAttribute("aria-current", "page");
    expect(runs).not.toHaveAttribute("aria-current");
    expect(
      screen.getByText(
        "Build a durable test suite from the prompts you already run by hand and automatically measure performance over time.",
      ),
    ).toBeTruthy();

    fireEvent.click(runs);
    expect(onLandingViewChange).toHaveBeenCalledWith("runs");
  });

  it("on a phone, keeps Run on the title's line and puts the tabs below", () => {
    render(
      <EvalsHeader
        onCreateSuite={vi.fn()}
        onSetupRun={vi.fn()}
        landingView="runs"
        onLandingViewChange={vi.fn()}
      />,
    );

    const actions = screen.getByTestId("evals-header-actions");
    const tabs = screen.getByTestId("evals-header-tabs");
    expect(actions).toContainElement(
      screen.getByRole("button", { name: /^run$/i }),
    );
    expect(tabs).toContainElement(
      screen.getByRole("navigation", { name: "Evaluate view" }),
    );
    // Phone: title, action, then the tabs on a full-width line of their own.
    expect(actions).toHaveClass("order-2", "ml-auto");
    expect(tabs).toHaveClass("order-3", "w-full");
    // From sm up: title, tabs, action, as before.
    expect(tabs).toHaveClass("sm:order-2", "sm:w-auto");
    expect(actions).toHaveClass("sm:order-3");
  });

  it("renders a minimal Evaluate / title trail on detail routes", () => {
    const onEvaluateClick = vi.fn();
    render(
      <EvalsHeader onCreateSuite={vi.fn()} onEvaluateClick={onEvaluateClick}>
        checkout-flow
      </EvalsHeader>,
    );

    expect(screen.queryByRole("heading", { name: "Evaluate" })).toBeNull();
    expect(
      screen.queryByText(/durable test suite from the prompts/i),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /^suites$/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^runs$/i })).toBeNull();

    const evaluate = screen.getByRole("button", { name: /^evaluate$/i });
    expect(evaluate.className).toMatch(/text-muted-foreground/);
    expect(evaluate.className).toMatch(/font-normal/);
    expect(screen.getByText("/")).toBeTruthy();
    const current = screen.getByRole("link", {
      name: "checkout-flow",
      current: "page",
    });
    expect(current.className).toMatch(/font-normal/);
    expect(
      screen.queryByRole("button", { name: /^create suite$/i }),
    ).toBeNull();

    fireEvent.click(evaluate);
    expect(onEvaluateClick).toHaveBeenCalledTimes(1);
  });

  it("hides Create suite when no handler is provided", () => {
    render(<EvalsHeader />);

    expect(
      screen.queryByRole("button", { name: /^create suite$/i }),
    ).toBeNull();
  });

  it("hides Create suite on detail routes even before the last crumb loads", () => {
    render(
      <EvalsHeader onCreateSuite={vi.fn()} isDetail>
        {null}
      </EvalsHeader>,
    );

    expect(screen.queryByRole("heading", { name: "Evaluate" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^create suite$/i }),
    ).toBeNull();
    // Both crumbs after "Evaluate" are conditional, so the separator has to be
    // too — otherwise the trail reads "Evaluate /" until the title resolves.
    expect(screen.queryByText("/")).toBeNull();
  });

  it("renders a clickable suite crumb so nested pages can go back", () => {
    const onSuiteClick = vi.fn();
    render(
      <EvalsHeader
        onEvaluateClick={vi.fn()}
        parentCrumb={{ label: "checkout-flow", onClick: onSuiteClick }}
      >
        Pay invoice
      </EvalsHeader>,
    );

    expect(
      screen.queryByRole("button", { name: /^create suite$/i }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "checkout-flow" }));
    expect(onSuiteClick).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("link", { name: "Pay invoice", current: "page" }),
    ).toBeTruthy();
  });
});

describe("EvaluateLandingHeader", () => {
  it("shows Suites then Runs, and Create suite as the only action", async () => {
    const user = userEvent.setup();
    const onTabChange = vi.fn(),
      create = vi.fn();
    render(
      <EvaluateLandingHeader
        tab="suites"
        onTabChange={onTabChange}
        onCreateSuite={create}
      />,
    );
    const tabs = screen.getByRole("navigation", { name: "Evaluate view" });
    expect(
      Array.from(tabs.querySelectorAll("button"), (tab) => tab.textContent),
    ).toEqual(["Suites", "Runs"]);
    expect(screen.getByRole("button", { name: "Suites" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await user.click(screen.getByRole("button", { name: "Runs" }));
    expect(onTabChange).toHaveBeenCalledWith("runs");
    await user.click(screen.getByRole("button", { name: "Create suite" }));
    expect(create).toHaveBeenCalledOnce();
    // Set up run and Add test case leave the landing: each row has its own Run.
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "More evaluate actions" }),
    ).toBeNull();
    expect(screen.queryByTestId("evaluate-tour-replay")).toBeNull();
  });

  it("keeps Take the tour beside Create suite when a replay is wired", async () => {
    const user = userEvent.setup();
    const tour = vi.fn();
    render(
      <EvaluateLandingHeader
        tab="runs"
        onTabChange={vi.fn()}
        onCreateSuite={vi.fn()}
        onStartTour={tour}
      />,
    );
    expect(screen.getByRole("button", { name: "Runs" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await user.click(screen.getByTestId("evaluate-tour-replay"));
    expect(tour).toHaveBeenCalledOnce();
  });
});
