import { act, fireEvent, render, screen } from "@testing-library/react";
import { getFunctionName, type FunctionReference } from "convex/server";
import {
  MemoryRouter,
  Route,
  Routes,
  useNavigate,
  useParams,
} from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionsPanel } from "@/components/sessions/SessionsPanel";
import { buildEvaluatePath } from "@/lib/app-navigation";
import { buildProjectPath } from "@/lib/project-route";
import { useUiToolsRegistry } from "@/lib/webmcp/ui-tools-registry";
import { SourceSessionAction } from "../source-session-action";

const PROJECT_ID = "k5700000000000000000000000a";
function resultPath(iterationId: string) {
  return buildProjectPath(
    PROJECT_ID,
    buildEvaluatePath({
      type: "run-detail",
      suiteId: "suite-1",
      runId: "run-1",
      resultPage: { caseKey: "case-1", iterationId },
    }),
  );
}

const mocks = vi.hoisted(() => ({
  member: true,
  authenticated: true,
  ready: true,
  preview: true as boolean | undefined,
  read: vi.fn(),
}));

vi.mock("@workos-inc/authkit-react", () => ({
  useAuth: () => ({ user: mocks.member ? { id: "member" } : null }),
}));

vi.mock("@/contexts/db-user-ready-context", () => ({
  useDbUserReady: () => mocks.ready,
}));
vi.mock("@/hooks/useEvalsPreview", () => ({
  useEvalsPreview: () =>
    mocks.member && mocks.authenticated && mocks.ready ? mocks.preview : false,
}));

vi.mock("convex/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("convex/react")>()),
  useConvexAuth: () => ({
    isAuthenticated: mocks.authenticated,
    isLoading: false,
  }),
  useQueries: (queries: {
    origin?: { query: FunctionReference<"query">; args: unknown };
  }) =>
    queries.origin
      ? {
          origin: mocks.read(
            getFunctionName(queries.origin.query),
            queries.origin.args,
          ),
        }
      : {},
  useQuery: () => undefined,
  usePaginatedQuery: () => ({ results: [], status: "Exhausted" }),
}));

vi.mock("@/components/connection/share-usage/ShareUsageThreadDetail", () => ({
  ShareUsageThreadDetail: ({ threadId }: { threadId: string }) => (
    <div data-testid="thread-detail">{threadId}</div>
  ),
}));

function origin(pick: string) {
  return {
    sourceSessionId: `document-${pick}`,
    journeyRunId: `journey-${pick}`,
    personaName: `Frozen persona ${pick}`,
    goal: `Frozen goal ${pick}`,
  };
}

function SelectedResult({ reviewActive }: { reviewActive: boolean }) {
  const { iterationId = "" } = useParams();
  const navigate = useNavigate();
  return (
    <>
      <h1>Selected result {iterationId}</h1>
      <button type="button" onClick={() => navigate(resultPath("b"))}>
        Select result b
      </button>
      <SourceSessionAction
        projectId={PROJECT_ID}
        iterationId={iterationId}
        reviewActive={reviewActive}
      />
    </>
  );
}

let goBack: () => void;
function Example({ reviewActive = false }: { reviewActive?: boolean }) {
  function Destination() {
    const navigate = useNavigate();
    goBack = () => navigate(-1);
    return <SessionsPanel projectId={PROJECT_ID} />;
  }
  return (
    <MemoryRouter initialEntries={[resultPath("a")]}>
      <Routes>
        <Route
          path={`/p/${PROJECT_ID}/evaluate/suite/suite-1/runs/run-1/cases/case-1/iterations/:iterationId`}
          element={<SelectedResult reviewActive={reviewActive} />}
        />
        <Route path={`/p/${PROJECT_ID}/sessions`} element={<Destination />} />
      </Routes>
    </MemoryRouter>
  );
}

function showSource() {
  fireEvent.click(screen.getByRole("button", { name: "View source session" }));
}

describe("selected result source session", () => {
  beforeEach(() => {
    mocks.member = true;
    mocks.authenticated = true;
    mocks.ready = true;
    mocks.preview = true;
    mocks.read
      .mockReset()
      .mockImplementation((_name, { iterationId }) => origin(iterationId));
    vi.stubEnv("VITE_MCPJAM_EVAL_SOURCE_SESSION", "true");
  });

  afterEach(() => vi.unstubAllEnvs());

  it("reveals frozen context on demand and opens the exact document in Sessions", () => {
    render(<Example />);
    expect(mocks.read).not.toHaveBeenCalled();
    expect(screen.queryByText("Frozen goal a")).not.toBeInTheDocument();
    showSource();
    expect(mocks.read).toHaveBeenCalledWith(
      "testSuites:getTestIterationImportOrigin",
      { iterationId: "a" },
    );
    expect(screen.getByText("Frozen persona a")).toBeVisible();
    expect(screen.getByText("Frozen goal a")).toBeVisible();
    const link = screen.getByRole("link", { name: "Open session" });
    expect(link).toHaveAttribute(
      "href",
      `/p/${PROJECT_ID}/sessions?session=document-a`,
    );
    fireEvent.click(link);
    expect(screen.getByTestId("thread-detail")).toHaveTextContent("document-a");
    act(() => goBack());
    expect(
      screen.getByRole("heading", { name: "Selected result a" }),
    ).toBeVisible();
  });

  it("drops the previous selection's context and waits for the new read", () => {
    const { rerender } = render(<Example />);
    showSource();
    expect(screen.getByText("Frozen goal a")).toBeVisible();
    mocks.read.mockReturnValue(undefined);
    fireEvent.click(screen.getByRole("button", { name: "Select result b" }));
    expect(mocks.read).not.toHaveBeenCalledWith(
      "testSuites:getTestIterationImportOrigin",
      { iterationId: "b" },
    );
    expect(screen.queryByText("Frozen goal a")).toBeNull();
    showSource();
    expect(mocks.read).toHaveBeenLastCalledWith(
      "testSuites:getTestIterationImportOrigin",
      { iterationId: "b" },
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "Loading source session",
    );

    mocks.read.mockReturnValue(origin("b"));
    rerender(<Example />);
    expect(screen.getByText("Frozen goal b")).toBeVisible();
    expect(screen.getByRole("link", { name: "Open session" })).toHaveAttribute(
      "href",
      `/p/${PROJECT_ID}/sessions?session=document-b`,
    );
  });

  it.each([
    {
      label: "off by default",
      setup: () => vi.stubEnv("VITE_MCPJAM_EVAL_SOURCE_SESSION", undefined),
    },
    {
      label: "flag is false",
      setup: () => vi.stubEnv("VITE_MCPJAM_EVAL_SOURCE_SESSION", "false"),
    },
    {
      label: "hosted guest",
      setup: () => {
        mocks.member = false;
      },
    },
    {
      label: "no Convex identity",
      setup: () => {
        mocks.authenticated = false;
      },
    },
    {
      label: "actor not ready",
      setup: () => {
        mocks.ready = false;
      },
    },
    { label: "blind review", reviewActive: true },
    {
      label: "Preview pending",
      setup: () => {
        mocks.preview = undefined;
      },
    },
    {
      label: "Preview denied",
      setup: () => {
        mocks.preview = false;
      },
    },
  ])("does not read when $label", ({ setup, reviewActive }) => {
    setup?.();
    render(<Example reviewActive={reviewActive} />);
    expect(
      screen.queryByRole("button", { name: "View source session" }),
    ).toBeNull();
    expect(mocks.read).not.toHaveBeenCalled();
  });

  it.each([
    { label: "missing, inaccessible, or expired", value: null },
    {
      label: "older backend",
      value: new Error("Could not find public function"),
    },
    { label: "denied read", value: new Error("Access denied") },
  ])("leaves the result usable when the source is $label", ({ value }) => {
    mocks.read.mockReturnValue(value);
    render(<Example />);
    expect(mocks.read).not.toHaveBeenCalled();
    showSource();
    expect(
      screen.getByRole("heading", { name: "Selected result a" }),
    ).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Couldn't open the source session for this result. Go back to the run results.",
    );
    expect(screen.queryByRole("link", { name: "Open session" })).toBeNull();
    expect(
      useUiToolsRegistry.getState().resolve("ui_eval_view_source"),
    ).toBeNull();
  });

  it("scopes WebMCP to the selected iteration and expires retained actions on navigation", async () => {
    render(<Example />);
    const selectedTool = (name: string) => {
      const tool = useUiToolsRegistry.getState().resolve(name);
      if (!tool) throw new Error(`Missing tool ${name}`);
      return tool;
    };
    const viewA = selectedTool("ui_eval_view_source");
    expect(
      useUiToolsRegistry.getState().resolve("ui_eval_open_source_session"),
    ).toBeNull();
    expect(mocks.read).not.toHaveBeenCalled();
    await act(async () => {
      await viewA.execute({});
    });
    const openA = selectedTool("ui_eval_open_source_session");
    fireEvent.click(screen.getByRole("button", { name: "Select result b" }));
    expect(await viewA.execute({})).toMatchObject({ isError: true });
    expect(await openA.execute({})).toMatchObject({ isError: true });
    expect(screen.queryByText("Frozen goal a")).toBeNull();
    expect(
      useUiToolsRegistry.getState().resolve("ui_eval_open_source_session"),
    ).toBeNull();
    await act(async () => {
      await selectedTool("ui_eval_view_source").execute({});
    });
    expect(mocks.read).toHaveBeenLastCalledWith(
      "testSuites:getTestIterationImportOrigin",
      { iterationId: "b" },
    );
    const openB = selectedTool("ui_eval_open_source_session");
    await act(async () => {
      await openB.execute({});
    });
    expect(screen.getByTestId("thread-detail")).toHaveTextContent("document-b");
    expect(
      useUiToolsRegistry.getState().resolve("ui_eval_view_source"),
    ).toBeNull();
    expect(
      useUiToolsRegistry.getState().resolve("ui_eval_open_source_session"),
    ).toBeNull();
    expect(await openB.execute({})).toMatchObject({ isError: true });
    act(() => goBack());
    expect(
      screen.getByRole("heading", { name: "Selected result b" }),
    ).toBeVisible();
    expect(screen.queryByText("Frozen goal b")).toBeNull();
  });

  it.each(["blind review", "member", "identity", "ready", "Preview"])(
    "clears source details and WebMCP actions after losing %s",
    async (loss) => {
      const { rerender } = render(<Example />);
      showSource();
      const retained = useUiToolsRegistry
        .getState()
        .resolve("ui_eval_open_source_session");
      expect(retained).not.toBeNull();
      if (loss === "member") mocks.member = false;
      if (loss === "identity") mocks.authenticated = false;
      if (loss === "ready") mocks.ready = false;
      if (loss === "Preview") mocks.preview = false;
      mocks.read.mockClear();
      rerender(<Example reviewActive={loss === "blind review"} />);
      expect(screen.queryByText("Frozen goal a")).toBeNull();
      expect(mocks.read).not.toHaveBeenCalled();
      expect(
        useUiToolsRegistry.getState().resolve("ui_eval_view_source"),
      ).toBeNull();
      expect(
        useUiToolsRegistry.getState().resolve("ui_eval_open_source_session"),
      ).toBeNull();
      expect(await retained?.execute({})).toMatchObject({ isError: true });
    },
  );
});
