import {
  cleanup,
  fireEvent,
  render as renderBare,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { withPageServices } from "@/test/page-services";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  rows: [] as unknown[],
  mutate: vi.fn(),
  action: vi.fn(),
  post: vi.fn(),
  track: vi.fn(),
  operation: undefined as Record<string, unknown> | undefined,
  target: {} as Record<string, unknown>,
  lookup: undefined as Promise<unknown> | undefined,
}));
vi.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useConvex: () => ({ mutation: state.mutate, action: state.action }),
  useQuery: (name: string) =>
    name === "users:getCurrentUser" ? { _id: "owned-user" } : state.rows,
}));
vi.mock("@/lib/apis/web/base", () => ({ webPost: state.post }));
// The page's telemetry sink records each outcome.
const render = (ui: ReactElement) =>
  renderBare(ui, {
    wrapper: withPageServices({
      telemetry: { track: (...args) => state.track(...args) },
    }),
  });
vi.mock("../use-legacy-form-operation", () => ({
  useLegacyFormOperation: () => ({
    operation: state.operation,
    resolveTarget: () => state.lookup ?? Promise.resolve(state.target),
  }),
}));
import { OwnedPluginFormHost } from "../OwnedPluginFormHost";
import { ownLegacyFormAnswers } from "@/lib/legacy-form-answers";
import { createInlineFormOutcomes } from "@/lib/mrtr-chat-resume";
import { watchOwnedLegacyInput } from "@/lib/owned-legacy-input";
import {
  composerFormStore,
} from "../composer-form-store";
import { pageStore } from "@/test/page-stores";

const schema = {
  type: "object",
  required: ["note"],
  properties: { note: { type: "string", minLength: 2 } },
};
const outcomes = () =>
  state.track.mock.calls
    .filter((call) => call[0] === "extension_operation_completed")
    .map((call) => call[1]);

describe("owned form response outcome", () => {
  beforeEach(() => {
    state.rows = [
      {
        rendezvousId: "owned-request",
        serverId: "owned-server",
        mode: "form",
        message: "Choose disposable parts",
        requestedSchema: schema,
        expiresAt: Date.now() + 60000,
        formDialect: "openai",
        pluginWorkspaceId: "workspace",
      },
    ];
    state.action.mockReset().mockResolvedValue(JSON.stringify(schema));
    state.mutate.mockReset().mockResolvedValue({ ok: true });
    state.post
      .mockReset()
      .mockResolvedValue({ ok: true, storageId: "owned-receipt" });
    state.track.mockClear();
    state.operation = undefined;
    state.target = {};
    state.lookup = undefined;
  });
  afterEach(() => {
    cleanup();
  });

  async function answer(
    button: string,
    profile?: "chatgpt" | "codex",
    sent = 1,
  ) {
    render(
      <OwnedPluginFormHost
        projectId="project"
        workspaceId="workspace"
        hostProfile={profile}
      />,
    );
    fireEvent.change(await screen.findByLabelText(/note/i), {
      target: { value: "PRIVATE_ANSWER" },
    });
    fireEvent.click(screen.getByRole("button", { name: button, exact: true }));
    if (sent) await waitFor(() => expect(outcomes()).toHaveLength(sent));
    else await waitFor(() => expect(state.mutate).toHaveBeenCalled());
  }

  it("records one success when the answer is delivered", async () => {
    await answer("Accept");
    expect(outcomes()).toEqual([
      {
        operation: "form_response",
        host_profile: "unknown",
        outcome: "success",
        error_code: "none",
        location: "host_workspace",
      },
    ]);
    expect(JSON.stringify(state.track.mock.calls)).not.toContain("PRIVATE");
  });

  it("records the client's runtime profile", async () => {
    await answer("Accept", "codex");
    expect(outcomes()).toEqual([
      expect.objectContaining({ host_profile: "codex", outcome: "success" }),
    ]);
  });

  it("records a decline as declined, not a failure", async () => {
    await answer("Decline");
    expect(outcomes()).toEqual([
      expect.objectContaining({ outcome: "declined", error_code: "none" }),
    ]);
  });

  it("records one failure when the server refuses the answer", async () => {
    state.mutate.mockResolvedValue({ ok: false, reason: "replica" });
    await answer("Accept");
    expect(outcomes()).toEqual([
      expect.objectContaining({ outcome: "failure", error_code: "other" }),
    ]);
  });

  describe("an answer its operation applies later", () => {
    const operation = {
      projectId: "project",
      workspaceId: "workspace",
      instanceId: "instance",
      generation: 1,
      serverId: "owned-server",
      invocationId: "call-1",
    };
    const toolCall = (state: string, extra: Record<string, unknown> = {}) => [
      {
        id: "assistant",
        role: "assistant" as const,
        parts: [
          {
            type: "tool-create_part",
            toolCallId: "call-1",
            state,
            ...extra,
          },
        ],
      },
    ];
    const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
    let release: (() => void) | undefined;
    beforeEach(() => {
      state.target = { operation };
    });
    afterEach(() => release?.());

    function codexChat() {
      const chat = createInlineFormOutcomes();
      // A chat form's lookup names its tool call, never an App operation.
      state.target = { toolCallId: "call-1" };
      release = ownLegacyFormAnswers(({ toolCallId }) =>
        toolCallId === "call-1"
          ? chat.track(toolCallId, toolCall("input-available") as never)
          : undefined,
      );
      return chat;
    }

    it("records a Codex inline answer only once its tool call resolves", async () => {
      const chat = codexChat();
      await answer("Accept", "codex", 0);
      await settled();
      expect(outcomes()).toEqual([]);
      chat.observe(toolCall("output-available", { output: {} }) as never);
      await waitFor(() =>
        expect(outcomes()).toEqual([
          expect.objectContaining({
            host_profile: "codex",
            outcome: "success",
          }),
        ]),
      );
    });

    it("sends an answer only once its operation is known, then waits for it", async () => {
      const chat = codexChat();
      let found!: (operation: unknown) => void;
      state.lookup = new Promise((resolve) => (found = resolve));
      const loaded = state.target;
      render(<OwnedPluginFormHost projectId="project" workspaceId="workspace" />);
      fireEvent.change(await screen.findByLabelText(/note/i), {
        target: { value: "hello" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Accept", exact: true }));
      await settled();
      expect(state.mutate).not.toHaveBeenCalled();
      found(loaded);
      await waitFor(() => expect(state.mutate).toHaveBeenCalled());
      await settled();
      expect(outcomes()).toEqual([]);
      chat.observe(toolCall("output-available", { output: {} }) as never);
      await waitFor(() =>
        expect(outcomes()).toEqual([
          expect.objectContaining({ outcome: "success" }),
        ]),
      );
    });

    it("does not count an answer whose form closed during the lookup", async () => {
      let found!: (operation: unknown) => void;
      state.lookup = new Promise((resolve) => (found = resolve));
      const loaded = state.target;
      const view = render(
        <OwnedPluginFormHost projectId="project" workspaceId="workspace" />,
      );
      fireEvent.change(await screen.findByLabelText(/note/i), {
        target: { value: "hello" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Accept", exact: true }));
      view.unmount();
      found(loaded);
      await settled();
      expect(state.mutate).not.toHaveBeenCalled();
      expect(outcomes()).toEqual([]);
    });

    it("does not count an answer whose form closed while its lookup failed", async () => {
      let fail!: (error: unknown) => void;
      state.lookup = new Promise((_, reject) => (fail = reject));
      const view = render(
        <OwnedPluginFormHost projectId="project" workspaceId="workspace" />,
      );
      fireEvent.change(await screen.findByLabelText(/note/i), {
        target: { value: "hello" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Accept", exact: true }));
      view.unmount();
      fail(new Error("503"));
      await settled();
      expect(state.mutate).not.toHaveBeenCalled();
      expect(outcomes()).toEqual([]);
    });

    it("does not send an Accept whose lookup failed, and counts the failure", async () => {
      let fail!: (error: unknown) => void;
      state.lookup = new Promise((_, reject) => (fail = reject));
      render(<OwnedPluginFormHost projectId="project" workspaceId="workspace" />);
      fireEvent.change(await screen.findByLabelText(/note/i), {
        target: { value: "hello" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Accept", exact: true }));
      fail(new Error("503"));
      await waitFor(() =>
        expect(outcomes()).toEqual([
          expect.objectContaining({ outcome: "failure", error_code: "other" }),
        ]),
      );
      expect(state.mutate).not.toHaveBeenCalled();
    });

    it("records a failure when the server never accepts the retry", async () => {
      const chat = codexChat();
      await answer("Accept", "codex", 0);
      chat.observe(
        toolCall("output-error", { errorText: "fixture refused" }) as never,
      );
      await waitFor(() =>
        expect(outcomes()).toEqual([
          expect.objectContaining({
            host_profile: "codex",
            outcome: "failure",
            error_code: "other",
          }),
        ]),
      );
    });

    it("records a refusal when the turn ends with the call still open", async () => {
      const chat = codexChat();
      await answer("Accept", "codex", 0);
      chat.finish(false, toolCall("input-available")[0] as never);
      await waitFor(() =>
        expect(outcomes()).toEqual([
          expect.objectContaining({ outcome: "failure", error_code: "refused" }),
        ]),
      );
    });

    it("records an App or Settings answer once its call returns", async () => {
      const stop = watchOwnedLegacyInput(
        pageStore(composerFormStore),
        operation,
        new AbortController().signal,
      );
      await answer("Accept", "chatgpt", 0);
      await settled();
      expect(outcomes()).toEqual([]);
      stop(new Error("fixture refused"));
      await waitFor(() =>
        expect(outcomes()).toEqual([
          expect.objectContaining({ outcome: "failure", error_code: "other" }),
        ]),
      );
    });

    it("does not count an answer whose call was stopped", async () => {
      const controller = new AbortController();
      watchOwnedLegacyInput(
        pageStore(composerFormStore),
        operation,
        controller.signal,
      );
      await answer("Accept", "chatgpt", 0);
      controller.abort();
      await settled();
      expect(outcomes()).toEqual([]);
    });
  });
});
