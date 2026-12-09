import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SuiteRunReviewContent } from "../suite-run-review";
import {
  ServerActionsProvider,
  type ServerActions,
} from "@/state/server-actions-context";
import { buildProjectServerPath, routePaths } from "@/lib/app-navigation";
import type { MockRunSignInRefusal } from "@/shared/mock-sign-in-refusal";
import type { RunPreflightState } from "../suite-run-preflight";
import type { EvalCase, EvalSuite } from "../../evals/types";

const state = vi.hoisted(() => ({ navigateApp: vi.fn() }));
vi.mock("@/lib/app-navigation", async (original) => ({
  ...(await original<typeof import("@/lib/app-navigation")>()),
  navigateApp: (to: string) => state.navigateApp(to),
}));

const suite = {
  _id: "suite",
  name: "Orders",
  environment: { servers: ["Acme Orders mock"] },
} as unknown as EvalSuite;
const cases = [
  { _id: "case", title: "Lists orders", models: [] },
] as unknown as EvalCase[];
const preflight: RunPreflightState = {
  disconnected: [],
  removed: [],
  refused: [],
  disabledProviders: [],
  serverName: (ref) => ref,
  realServerOf: (mockId) => (mockId === "m1" ? "srv-acme" : undefined),
};
const named = { mockId: "m1", mockName: "Acme Orders mock" };

/** The sheet after Start was refused with `refusal`, inside an app shell that can sign in. */
async function refusedWith(refusal: MockRunSignInRefusal, message: string) {
  const signInToMock = vi.fn().mockResolvedValue({ kind: "redirect" });
  const onStart = vi
    .fn()
    .mockRejectedValue(
      Object.assign(new Error(message), { mockSignIn: refusal }),
    );
  render(
    <ServerActionsProvider
      actions={{ signInToMock } as unknown as ServerActions}
    >
      <SuiteRunReviewContent
        suite={suite}
        cases={cases}
        hostNamesById={new Map()}
        onStart={onStart}
        onClose={vi.fn()}
        preflight={preflight}
      />
    </ServerActionsProvider>,
  );
  await userEvent.click(screen.getByRole("button", { name: /Start run/ }));
  expect(await screen.findByTestId("preflight-mock-sign-in")).toHaveTextContent(
    message,
  );
  // The notice says it once; the line above Start doesn't repeat it.
  expect(screen.getAllByText(message)).toHaveLength(1);
  return { signInToMock };
}

describe("Set up run after a refused sign-in to a mock", () => {
  beforeEach(() => state.navigateApp.mockReset());

  it("offers Sign in when there is no sign-in", async () => {
    const message =
      "Sign in to Acme Orders mock once so runs can use it. Each run signs in as the person who starts it.";
    const { signInToMock } = await refusedWith(
      { code: "MOCK_SIGN_IN_REQUIRED", ...named },
      message,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Sign in to Acme Orders mock" }),
    );
    expect(signInToMock).toHaveBeenCalledWith("m1");
  });

  it("offers Sign in again when the sign-in lacks a scope", async () => {
    const message =
      "Your sign-in to Acme Orders mock doesn't grant orders:write, which this version needs. Sign in again to grant every scope it declares.";
    const { signInToMock } = await refusedWith(
      {
        code: "MOCK_SIGN_IN_SCOPES_MISSING",
        ...named,
        missing: ["orders:write"],
      },
      message,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Sign in to Acme Orders mock again" }),
    );
    expect(signInToMock).toHaveBeenCalledWith("m1");
  });

  it("offers Sign in again when the account live calls used was removed", async () => {
    const message =
      "Acme Orders mock makes live calls to Acme Orders, and the account your sign-in uses was removed. Sign in to Acme Orders mock again and choose another Acme Orders account.";
    await refusedWith(
      {
        code: "MOCK_REAL_ACCOUNT_UNAVAILABLE",
        ...named,
        serverName: "Acme Orders",
        account: "removed",
      },
      message,
    );
    expect(
      screen.getByRole("button", { name: "Sign in to Acme Orders mock again" }),
    ).toHaveTextContent("Sign in again");
  });

  it("offers Reconnect on the real server's page when its account needs reconnecting", async () => {
    const message =
      "Acme Orders mock makes live calls to Acme Orders, and the account your sign-in uses needs reconnecting. Reconnect it on Acme Orders, then start the run again.";
    const { signInToMock } = await refusedWith(
      {
        code: "MOCK_REAL_ACCOUNT_UNAVAILABLE",
        ...named,
        serverName: "Acme Orders",
        account: "needs-reconnect",
      },
      message,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Reconnect Acme Orders" }),
    );
    expect(state.navigateApp).toHaveBeenCalledWith(
      buildProjectServerPath("srv-acme"),
    );
    expect(signInToMock).not.toHaveBeenCalled();
  });

  it("offers Connect when there is no account on the real server", async () => {
    const message =
      "Acme Orders mock makes live calls to Acme Orders, and you have no Acme Orders account in this project. Connect Acme Orders, then sign in to Acme Orders mock again.";
    await refusedWith(
      {
        code: "MOCK_REAL_ACCOUNT_UNAVAILABLE",
        mockId: "m9",
        mockName: "Acme Orders mock",
        serverName: "Acme Orders",
        account: "none",
      },
      message,
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Connect Acme Orders" }),
    );
    expect(state.navigateApp).toHaveBeenCalledWith(routePaths.servers);
  });

  it("says why when the sign-in couldn't start", async () => {
    const { signInToMock } = await refusedWith(
      { code: "MOCK_SIGN_IN_REQUIRED", ...named },
      "Sign in to Acme Orders mock once so runs can use it.",
    );
    signInToMock.mockResolvedValueOnce({
      kind: "error",
      error: "Couldn't reach the mock's sign-in.",
    });
    await userEvent.click(
      screen.getByRole("button", { name: "Sign in to Acme Orders mock" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't reach the mock's sign-in.",
    );
  });
});
