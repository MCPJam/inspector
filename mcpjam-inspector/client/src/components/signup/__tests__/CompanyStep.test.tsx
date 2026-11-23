import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ShownCompanyStep } from "@/hooks/useWorkOrganizations";
import { CompanyStep, personalLabel, workLabel } from "../CompanyStep";

const JOIN: ShownCompanyStep = {
  step: "join",
  organizationId: "org_acme",
  name: "Acme",
  domain: "acme.com",
  joinWithoutApproval: false,
};
const OWNER: ShownCompanyStep = { ...JOIN, step: "owner" };
const AUTO_JOIN: ShownCompanyStep = { ...JOIN, joinWithoutApproval: true };

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderStep(
  overrides: Partial<Parameters<typeof CompanyStep>[0]> = {},
) {
  const actions = {
    ask: vi.fn(() => Promise.resolve(true)),
    continue: vi.fn(() => Promise.resolve()),
    join: vi.fn(() => Promise.resolve()),
    setup: vi.fn(() => Promise.resolve()),
    move: vi.fn(() => Promise.resolve()),
  };
  const onDone = vi.fn();
  render(
    <CompanyStep
      step={JOIN}
      personalOrganizationName="Jo's Org"
      email="jo@acme.com"
      userId="user_jo"
      actions={actions}
      onDone={onDone}
      {...overrides}
    />,
  );
  return { actions, onDone };
}

const button = (name: string) => screen.getByRole("button", { name });

describe("CompanyStep", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => consoleError.mockRestore());

  it("labels the organizations in one place", () => {
    expect(workLabel("Acme")).toBe("Acme (Work)");
    expect(personalLabel("Jo's Org")).toBe("Jo's Org (Personal)");
    expect(personalLabel(null)).toBe("your Personal organization");
  });

  it("asks to join the Work organization", () => {
    renderStep();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(
      screen.getByRole("heading", { name: "Join Acme (Work) on MCPJam?" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "An owner or admin approves new members of your company's Work organization.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Acme (Work)")).toBeInTheDocument();
    expect(
      screen.getByText("Work organization for acme.com"),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button").map((element) => element.textContent),
    ).toEqual(["Ask to join", "Continue in Personal"]);
    expect(
      screen.getByText("Your projects stay in Jo's Org (Personal) either way."),
    ).toBeInTheDocument();
    expect(screen.getByText("Signed in as jo@acme.com")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "MCPJam" })).toHaveAttribute(
      "src",
      "/mcp_jam.svg",
    );
  });

  it("sends the request, then shows it was sent and focuses Continue", async () => {
    const { actions, onDone } = renderStep();
    const pending = deferred<boolean>();
    actions.ask.mockReturnValue(pending.promise);

    fireEvent.click(button("Ask to join"));
    expect(actions.ask).toHaveBeenCalledTimes(1);
    expect(button("Ask to join")).toBeDisabled();
    expect(button("Continue in Personal")).toBeDisabled();
    expect(button("Ask to join").closest("[aria-busy]")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(button("Ask to join").querySelector(".animate-spin")).not.toBeNull();

    await act(async () => pending.resolve(true));

    expect(
      screen.getByRole("heading", { name: "Request sent to Acme (Work)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "You'll get an email when an owner or admin approves it. Until then you work in your Personal organization.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("Waiting for approval")).toBeInTheDocument();
    expect(
      screen.getByText("Work organization for acme.com"),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(button("Continue")).toHaveFocus();
    expect(screen.getByText("Signed in as jo@acme.com")).toBeInTheDocument();

    fireEvent.click(button("Continue"));
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledWith();
    expect(actions.continue).not.toHaveBeenCalled();
    expect(actions.ask).toHaveBeenCalledTimes(1);
  });

  it("says the request was not sent and lets them try again", async () => {
    const { actions } = renderStep();
    actions.ask.mockRejectedValueOnce(new Error("offline"));

    await act(async () => fireEvent.click(button("Ask to join")));

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn't send your request. Try again, or continue in Personal and ask from Home later.",
    );
    expect(button("Ask to join")).toBeEnabled();
    expect(button("Continue in Personal")).toBeEnabled();
    expect(button("Ask to join").closest("[aria-busy]")).toHaveAttribute(
      "aria-busy",
      "false",
    );
    expect(consoleError).toHaveBeenCalled();

    await act(async () => fireEvent.click(button("Ask to join")));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Request sent to Acme (Work)" }),
    ).toBeInTheDocument();
  });

  it("leaves without claiming a request when another tab already continued", async () => {
    const { actions, onDone } = renderStep();
    actions.ask.mockResolvedValueOnce(false);

    await act(async () => fireEvent.click(button("Ask to join")));

    expect(onDone).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("heading", { name: "Request sent to Acme (Work)" }),
    ).toBeNull();
    expect(screen.queryByText("Waiting for approval")).toBeNull();
  });

  it("continues in Personal after saving the choice", async () => {
    const { actions, onDone } = renderStep();
    const pending = deferred();
    actions.continue.mockReturnValue(pending.promise);

    fireEvent.click(button("Continue in Personal"));
    expect(actions.continue).toHaveBeenCalledTimes(1);
    expect(button("Ask to join")).toBeDisabled();
    expect(onDone).not.toHaveBeenCalled();

    await act(async () => pending.resolve());
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledWith();
    expect(actions.ask).not.toHaveBeenCalled();
  });

  it("still leaves the step when saving the choice fails", async () => {
    const { actions, onDone } = renderStep();
    actions.continue.mockRejectedValueOnce(new Error("offline"));

    await act(async () => fireEvent.click(button("Continue in Personal")));

    expect(onDone).toHaveBeenCalledTimes(1);
    expect(consoleError).toHaveBeenCalled();
  });

  const renderOwner = () =>
    renderStep({
      step: OWNER,
      personalOrganizationName: "Alex's Org",
      email: "alex@acme.com",
    });
  const SET_UP = "Set up Acme (Work) as a new org";
  const MOVE = "Move Alex's Org (Personal) to Acme (Work)…";
  const CONTINUE_OWNER = "Continue to Alex's Org (Personal)";

  it("tells the first signup they own the Work organization and offers three choices", async () => {
    const { actions, onDone } = renderOwner();
    expect(
      screen.getByRole("heading", {
        name: "You’re now the owner of Acme (Work)",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "You’re the first person from acme.com to sign up, so you own your company’s Work organization. You’re in Alex's Org (Personal) for now.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Work organization for acme.com"),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button").map((element) => element.textContent),
    ).toEqual([SET_UP, MOVE, CONTINUE_OWNER]);
    expect(screen.getByText("Signed in as alex@acme.com")).toBeInTheDocument();

    await act(async () => fireEvent.click(button(CONTINUE_OWNER)));
    expect(actions.continue).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledWith();
  });

  it("sets up the Work organization, then leaves to it", async () => {
    const { actions, onDone } = renderOwner();
    const pending = deferred();
    actions.setup.mockReturnValue(pending.promise);

    fireEvent.click(button(SET_UP));
    expect(actions.setup).toHaveBeenCalledTimes(1);
    for (const name of [SET_UP, MOVE, CONTINUE_OWNER]) {
      expect(button(name)).toBeDisabled();
    }
    expect(button(SET_UP).querySelector(".animate-spin")).not.toBeNull();
    expect(button(MOVE).querySelector(".animate-spin")).toBeNull();
    expect(onDone).not.toHaveBeenCalled();

    await act(async () => pending.resolve());
    expect(onDone).toHaveBeenCalledWith("work");
    expect(actions.continue).not.toHaveBeenCalled();
  });

  it("moves the Personal organization, then leaves to the move review", async () => {
    const { actions, onDone } = renderOwner();
    await act(async () => fireEvent.click(button(MOVE)));
    expect(actions.move).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledWith("move");
  });

  it.each([
    ["setup", SET_UP],
    ["move", MOVE],
  ] as const)(
    "leaves to Personal when %s fails, where Home offers it again",
    async (choice, label) => {
      const { actions, onDone } = renderOwner();
      actions[choice].mockRejectedValueOnce(new Error("offline"));
      await act(async () => fireEvent.click(button(label)));
      expect(onDone).toHaveBeenCalledTimes(1);
      expect(onDone).toHaveBeenCalledWith();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(consoleError).toHaveBeenCalled();
    },
  );

  it("names the Personal organization by a phrase when its name is unknown", () => {
    renderStep({ step: OWNER, personalOrganizationName: null });
    expect(
      button("Continue to your Personal organization"),
    ).toBeInTheDocument();
    expect(
      button("Move your Personal organization to Acme (Work)…"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/You’re in your Personal organization for now\./),
    ).toBeInTheDocument();
  });

  it("offers Join when the company needs no approval", async () => {
    const { actions, onDone } = renderStep({ step: AUTO_JOIN });
    expect(
      screen.getByRole("heading", { name: "Join Acme (Work) on MCPJam?" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Anyone with a verified acme.com email can join your company's Work organization.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getAllByRole("button").map((element) => element.textContent),
    ).toEqual(["Join Acme (Work)", "Continue in Personal"]);
    expect(
      screen.getByText(
        "Your projects stay in Jo's Org (Personal). If Acme (Work) pays per seat, its owner approves payment for your seat before you get access.",
      ),
    ).toBeInTheDocument();

    const pending = deferred();
    actions.join.mockReturnValue(pending.promise);
    fireEvent.click(button("Join Acme (Work)"));
    expect(button("Continue in Personal")).toBeDisabled();
    expect(
      button("Join Acme (Work)").querySelector(".animate-spin"),
    ).not.toBeNull();
    await act(async () => pending.resolve());
    expect(actions.join).toHaveBeenCalledTimes(1);
    expect(actions.ask).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledWith("work");
  });

  it("says joining failed and lets them try again", async () => {
    const { actions, onDone } = renderStep({ step: AUTO_JOIN });
    actions.join.mockRejectedValueOnce(new Error("offline"));

    await act(async () => fireEvent.click(button("Join Acme (Work)")));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn't join Acme (Work). Try again, or continue in Personal and join from Home later.",
    );
    expect(button("Join Acme (Work)")).toBeEnabled();
    expect(button("Continue in Personal")).toBeEnabled();
    expect(onDone).not.toHaveBeenCalled();

    await act(async () => fireEvent.click(button("Join Acme (Work)")));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(onDone).toHaveBeenCalledWith("work");
  });

  it("says who is signed in without an email", () => {
    renderStep({ email: null });
    expect(screen.getByText("Signed in to MCPJam")).toBeInTheDocument();
  });
});
