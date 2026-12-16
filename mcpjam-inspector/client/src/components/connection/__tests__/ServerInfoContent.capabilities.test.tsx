import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createConnectedServer } from "@/test/factories";

vi.mock("@/hooks/use-hosted-oauth-connections", () => ({
  useHostedOAuthConnections: () => ({ connections: [], shared: false, loaded: true }),
}));

import { ServerInfoContent } from "../ServerInfoContent";

const server = createConnectedServer({
  name: "atlas",
  initializationInfo: {
    protocolVersion: "2025-11-25",
    serverCapabilities: { tools: {}, prompts: {} },
    clientCapabilities: { elicitation: {} },
  },
});

describe("ServerInfoContent's capabilities", () => {
  it("shows the raw server and client JSON without a summary line", () => {
    render(<ServerInfoContent sections="info" server={server} />);
    expect(screen.getByText("Server Capabilities")).toBeInTheDocument();
    expect(screen.getByText("Client Capabilities")).toBeInTheDocument();
    expect(screen.queryByText("Capabilities")).toBeNull();
    expect(screen.queryByText("Tools, Prompts")).toBeNull();
  });

  it("does not show a logging/setLevel deprecation note for 2026-07-28 servers", () => {
    const modernServer = createConnectedServer({
      name: "caniuse",
      initializationInfo: {
        protocolVersion: "2026-07-28",
        serverCapabilities: { tools: {} },
      },
    });
    render(<ServerInfoContent sections="info" server={modernServer} />);
    expect(screen.getByText("2026-07-28")).toBeInTheDocument();
    expect(screen.queryByText(/SEP-2577/i)).toBeNull();
    expect(screen.queryByText(/logging\/setLevel/i)).toBeNull();
  });
});
