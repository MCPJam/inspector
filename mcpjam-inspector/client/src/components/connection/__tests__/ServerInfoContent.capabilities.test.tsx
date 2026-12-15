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
  },
});

describe("ServerInfoContent's capabilities", () => {
  it("reads initializationInfo when the canvas gives it nothing", () => {
    render(<ServerInfoContent sections="info" server={server} />);
    expect(screen.getByText("Tools, Prompts")).toBeInTheDocument();
  });

  it("shows the server canvas's evaluated capabilities instead", () => {
    render(
      <ServerInfoContent
        sections="info"
        server={server}
        evaluatedCapabilities={["Tools", "Resources"]}
      />,
    );
    expect(screen.getByText("Tools, Resources")).toBeInTheDocument();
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
