import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import { HomeTab } from "../HomeTab";
const workCards = vi.hoisted(() => ({ answer: undefined as unknown }));
vi.mock("convex/react", () => ({
  useQuery: () => undefined,
  useMutation: () => vi.fn(),
  // workHome:getCards is Home's only soft read here.
  useQueries: (queries: object) => Object.fromEntries(Object.keys(queries).map((key) => [key, workCards.answer])),
}));
vi.mock("@workos-inc/authkit-react", () => ({ useAuth: () => ({ user: null }) }));
vi.mock("@/lib/app-navigation", () => ({ useAppNavigate: () => vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track: vi.fn() }));
vi.mock("../home/OrgStatsStrip", () => ({ OrgStatsStrip: () => null }));
vi.mock("../home/RecommendedServers", () => ({ RecommendedServers: () => null }));
vi.mock("../home/RecommendedHosts", () => ({ RecommendedHosts: () => null }));
vi.mock("../home/ProductUpdatesRow", () => ({ ProductUpdatesRow: () => null }));
vi.mock("../home/SharedSlackChannelCard", () => ({ SharedSlackChannelCard: () => null }));
vi.mock("../mcpjam-agent/McpjamAgentHero", () => ({ McpjamAgentHero: () => <div>Home composer</div> }));
vi.mock("../mcpjam-agent/McpjamAgentThread", () => ({ McpjamAgentThread: () => <div>Home conversation</div> }));
it.each(["/home", "/home?compose=1"])("shows the composer on %s", (url) => {
  render(<MemoryRouter initialEntries={[url]}><HomeTab projectId="p" organizationId="org" /></MemoryRouter>);
  expect(screen.getByText("Home composer")).toBeVisible();
});
it("resumes a Home conversation", () => {
  render(<MemoryRouter initialEntries={["/home?session=general-1"]}><HomeTab projectId="p" organizationId="org" /></MemoryRouter>);
  expect(screen.getByText("Home conversation")).toBeVisible();
  expect(screen.getByRole("button", { name: "Back to home" })).toBeVisible();
});
it.each(["/home", "/home?compose=1", "/home?session=general-1"])(
  "offers no agent on %s when the server turns it off",
  (url) => {
    window.__MCP_RUNTIME_CONFIG__ = { platformAgentDisabled: true };
    try {
      render(<MemoryRouter initialEntries={[url]}><HomeTab projectId="p" organizationId="org" /></MemoryRouter>);
      expect(screen.queryByText("Home composer")).toBeNull();
      expect(screen.queryByText("Home conversation")).toBeNull();
      expect(screen.queryByRole("button", { name: "Back to home" })).toBeNull();
    } finally {
      delete window.__MCP_RUNTIME_CONFIG__;
    }
  },
);
it("shows the company card under the greeting, and Home as before when the cards fail", () => {
  const company = { organizationId: "org_acme", name: "Acme", domain: "acme.com", joinWithoutApproval: false, state: "ask" };
  workCards.answer = { company };
  const view = render(<MemoryRouter initialEntries={["/home"]}><HomeTab projectId="p" organizationId="org" /></MemoryRouter>);
  const card = screen.getByRole("heading", { name: "Acme (Work) is on MCPJam" });
  expect(screen.getByRole("heading", { level: 1 }).compareDocumentPosition(card)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  view.unmount();
  workCards.answer = new Error("getCards failed");
  render(<MemoryRouter initialEntries={["/home"]}><HomeTab projectId="p" organizationId="org" /></MemoryRouter>);
  expect(screen.getByRole("heading", { level: 1 })).toBeVisible();
  expect(screen.queryByRole("heading", { level: 3 })).toBeNull();
  expect(screen.getByText("Home composer")).toBeVisible();
});
