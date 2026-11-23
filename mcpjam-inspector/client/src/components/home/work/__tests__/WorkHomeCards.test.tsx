import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  WorkHomeActions,
  WorkHomeCards as Cards,
} from "@/hooks/useWorkHome";
import { WorkHomeCards } from "../WorkHomeCards";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/toast", () => ({ toast: { error: toastError } }));

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = new Date(2026, 10, 23, 10).getTime();
const COMPANY: NonNullable<Cards["company"]> = {
  organizationId: "org_acme",
  name: "Acme",
  domain: "acme.com",
  joinWithoutApproval: false,
  state: "ask",
};
const OWNER: NonNullable<Cards["owner"]> = {
  organizationId: "org_acme",
  name: "Acme",
  domain: "acme.com",
  personalOrganizationId: "org_alex",
  personalName: "Alex's Org",
};
const DECLINED = {
  organizationId: "org_acme",
  name: "Acme",
  requestId: "req_jo",
};

function requests(count: number, names: string[], waited = 2 * DAY_MS) {
  const newest = {
    requestId: "req_jo",
    name: "Jo Chen",
    email: "jo@acme.com",
    requestedAt: NOW,
  };
  return { count, names, oldestRequestedAt: NOW - waited, newest };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function Location() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}

function renderCards(cards: Cards, overrides: Partial<WorkHomeActions> = {}) {
  const actions: WorkHomeActions = {
    ask: vi.fn(() => Promise.resolve()),
    join: vi.fn(() => Promise.resolve("member" as const)),
    setUp: vi.fn(() => Promise.resolve()),
    move: vi.fn(() => Promise.resolve()),
    dismiss: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
  const view = render(
    <MemoryRouter initialEntries={["/home"]}>
      <WorkHomeCards
        organizationId="org_acme"
        organizationName="Acme"
        cards={cards}
        personalOrganizationName="Jo's Org"
        actions={actions}
        now={NOW}
      />
      <Location />
    </MemoryRouter>,
  );
  return { actions, view };
}

const location = () => screen.getByRole("status").textContent;
const button = (name: string) => screen.getByRole("button", { name });
const buttonNames = () =>
  screen.queryAllByRole("button").map((element) => element.textContent);
const titles = () =>
  screen.queryAllByRole("heading", { level: 3 }).map((h) => h.textContent);

describe("WorkHomeCards", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    toastError.mockReset();
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => consoleError.mockRestore());

  it("renders nothing without a card", () => {
    const { view } = renderCards({ requests: requests(0, []) });
    expect(view.container.querySelector("h3")).toBeNull();
  });

  it("orders owner, company, declined and requests", () => {
    renderCards({
      requests: requests(1, ["Jo Chen"]),
      declined: DECLINED,
      company: COMPANY,
      owner: OWNER,
    });
    expect(titles()).toEqual([
      "You're the owner of Acme (Work)",
      "Acme (Work) is on MCPJam",
      "Your request to join Acme (Work) wasn't approved",
      "Jo Chen asked to join Acme (Work)",
    ]);
  });

  it("asks to join the company's Work organization", async () => {
    const { actions } = renderCards({ company: COMPANY });
    expect(titles()).toEqual(["Acme (Work) is on MCPJam"]);
    expect(
      screen.getByText(
        "Your company's Work organization for acme.com. An owner or admin approves new members.",
      ),
    ).toBeVisible();
    expect(buttonNames()).toEqual(["Ask to join"]);
    fireEvent.click(button("Ask to join"));
    await waitFor(() => expect(button("Ask to join")).toBeEnabled());
    expect(actions.ask).toHaveBeenCalledWith("org_acme");
    expect(location()).toBe("/home");
  });

  it("joins without approval and enters the Work organization", async () => {
    const { actions } = renderCards({ company: { ...COMPANY, state: "join" } });
    expect(
      screen.getByText(
        "Your company's Work organization for acme.com. Anyone with a verified acme.com email can join.",
      ),
    ).toBeVisible();
    fireEvent.click(button("Join Acme (Work)"));
    await waitFor(() => expect(location()).toBe("/organizations/org_acme"));
    expect(actions.join).toHaveBeenCalledWith("org_acme");
  });

  it("stays on Home when the seat still needs payment", async () => {
    const { actions } = renderCards(
      { company: { ...COMPANY, state: "join" } },
      { join: vi.fn(() => Promise.resolve("seat_pending" as const)) },
    );
    fireEvent.click(button("Join Acme (Work)"));
    await waitFor(() => expect(button("Join Acme (Work)")).toBeEnabled());
    expect(actions.join).toHaveBeenCalledTimes(1);
    expect(location()).toBe("/home");
  });

  it.each([
    [
      "requested",
      "Request sent to Acme (Work)",
      "Waiting for approval",
      "You'll get an email when an owner or admin approves it.",
    ],
    [
      "seat_pending",
      "Joining Acme (Work)",
      "Seat payment pending",
      "The owner of Acme (Work) approves payment for your seat. You get access once it's paid.",
    ],
  ] as const)(
    "shows %s with its pill and no button",
    (state, title, pill, text) => {
      renderCards({ company: { ...COMPANY, state } });
      expect(titles()).toEqual([title]);
      expect(screen.getByText(pill)).toBeVisible();
      expect(screen.getByText(text)).toBeVisible();
      expect(buttonNames()).toEqual([]);
    },
  );

  it("disables the card while asking and toasts a failure", async () => {
    const ask = deferred<void>();
    renderCards({ company: COMPANY }, { ask: () => ask.promise });
    fireEvent.click(button("Ask to join"));
    expect(button("Ask to join")).toBeDisabled();
    expect(button("Ask to join")).toHaveAttribute("aria-busy", "true");
    await act(async () => ask.reject(new Error("offline")));
    expect(toastError).toHaveBeenCalledWith(
      "Couldn't send your request. Try again.",
    );
    expect(button("Ask to join")).toBeEnabled();
    expect(button("Ask to join")).toHaveAttribute("aria-busy", "false");
  });

  it("toasts a failed join and stays", async () => {
    renderCards(
      { company: { ...COMPANY, state: "join" } },
      { join: () => Promise.reject(new Error("JOIN_UNAVAILABLE")) },
    );
    fireEvent.click(button("Join Acme (Work)"));
    await waitFor(() => expect(button("Join Acme (Work)")).toBeEnabled());
    expect(toastError).toHaveBeenCalledWith(
      "Couldn't join Acme (Work). Try again.",
    );
    expect(location()).toBe("/home");
  });

  describe("owner card", () => {
    it("offers Set up and Move, and nothing to dismiss", () => {
      renderCards({ owner: OWNER });
      expect(
        screen.getByText(
          "Set it up as a new org, or move the projects in Alex's Org (Personal) into it.",
        ),
      ).toBeVisible();
      expect(buttonNames()).toEqual([
        "Set up Acme (Work) as a new org",
        "Move Alex's Org (Personal) to Acme (Work)…",
      ]);
    });

    it("sets up the Work organization, then enters it", async () => {
      const setUp = deferred<void>();
      const { actions } = renderCards(
        { owner: OWNER },
        { setUp: vi.fn(() => setUp.promise) },
      );
      fireEvent.click(button("Set up Acme (Work) as a new org"));
      expect(button("Set up Acme (Work) as a new org")).toHaveAttribute(
        "aria-busy",
        "true",
      );
      expect(
        button("Move Alex's Org (Personal) to Acme (Work)…"),
      ).toBeDisabled();
      await act(async () => setUp.resolve());
      expect(actions.setUp).toHaveBeenCalledTimes(1);
      expect(location()).toBe("/organizations/org_acme");
    });

    it("toasts a failed Set up and stays", async () => {
      renderCards(
        { owner: OWNER },
        { setUp: () => Promise.reject(new Error("offline")) },
      );
      fireEvent.click(button("Set up Acme (Work) as a new org"));
      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith(
          "Couldn't set up Acme (Work). Try again.",
        ),
      );
      expect(location()).toBe("/home");
      expect(button("Set up Acme (Work) as a new org")).toBeEnabled();
    });

    it.each([
      ["succeeds", () => Promise.resolve()],
      ["fails", () => Promise.reject(new Error("offline"))],
    ])("opens the move review when the call %s", async (_, move) => {
      const { actions } = renderCards({ owner: OWNER }, { move: vi.fn(move) });
      fireEvent.click(button("Move Alex's Org (Personal) to Acme (Work)…"));
      await waitFor(() =>
        expect(location()).toBe("/organizations/org_alex?move=review"),
      );
      expect(actions.move).toHaveBeenCalledTimes(1);
    });

    it("stays and logs without a Personal organization", async () => {
      const { actions } = renderCards({
        owner: { ...OWNER, personalOrganizationId: null, personalName: null },
      });
      fireEvent.click(
        button("Move your Personal organization to Acme (Work)…"),
      );
      await waitFor(() => expect(consoleError).toHaveBeenCalled());
      expect(actions.move).toHaveBeenCalledTimes(1);
      expect(location()).toBe("/home");
    });
  });

  describe("declined card", () => {
    it("says the request wasn't approved and hides at once on Dismiss", () => {
      const { actions } = renderCards(
        { declined: DECLINED },
        { dismiss: vi.fn(() => deferred<void>().promise) },
      );
      expect(
        screen.getByText(
          "If you think this is a mistake, ask an owner or admin at your company. Your projects stay in Jo's Org (Personal).",
        ),
      ).toBeVisible();
      fireEvent.click(button("Dismiss"));
      expect(titles()).toEqual([]);
      expect(actions.dismiss).toHaveBeenCalledTimes(1);
      expect(actions.dismiss).toHaveBeenCalledWith("org_acme", "declined");
    });

    it("logs a failed dismissal and stays hidden", async () => {
      renderCards(
        { declined: DECLINED },
        { dismiss: () => Promise.reject(new Error("offline")) },
      );
      fireEvent.click(button("Dismiss"));
      await waitFor(() => expect(consoleError).toHaveBeenCalled());
      expect(titles()).toEqual([]);
      expect(toastError).not.toHaveBeenCalled();
    });
  });

  describe("waiting requests", () => {
    it("shows one request and opens Members & sharing", () => {
      renderCards({ requests: requests(1, ["Jo Chen"]) });
      expect(titles()).toEqual(["Jo Chen asked to join Acme (Work)"]);
      expect(
        screen.getByText(
          "jo@acme.com · Asked to join today. An owner or admin approves or declines.",
        ),
      ).toBeVisible();
      fireEvent.click(button("Review request"));
      expect(location()).toBe("/organizations/org_acme/members");
    });

    it("names a request without a name by its email", () => {
      const one = requests(1, ["jo@acme.com"]);
      renderCards({
        requests: { ...one, newest: { ...one.newest, name: " " } },
      });
      expect(titles()).toEqual(["jo@acme.com asked to join Acme (Work)"]);
    });

    it.each([
      [2, "Jo Chen and Morgan Park. The oldest has waited 2 days."],
      [3, "Jo Chen, Morgan Park and 1 other. The oldest has waited 2 days."],
      [5, "Jo Chen, Morgan Park and 3 others. The oldest has waited 2 days."],
    ])("stacks %i requests with a count", (count, text) => {
      renderCards({ requests: requests(count, ["Jo Chen", "Morgan Park"]) });
      expect(titles()).toEqual([`${count} people asked to join Acme (Work)`]);
      expect(screen.getByText(`${count} pending`)).toBeVisible();
      expect(screen.getByText(text)).toBeVisible();
      fireEvent.click(button("Review requests"));
      expect(location()).toBe("/organizations/org_acme/members");
    });

    it.each([
      [DAY_MS, "The oldest has waited 1 day."],
      [DAY_MS - 1, "The oldest arrived today."],
    ])("says how long the oldest waited (%i ms)", (waited, age) => {
      renderCards({
        requests: requests(2, ["Jo Chen", "Morgan Park"], waited),
      });
      expect(screen.getByText(`Jo Chen and Morgan Park. ${age}`)).toBeVisible();
    });
  });
});
