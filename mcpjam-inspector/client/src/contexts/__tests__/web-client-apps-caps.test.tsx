/**
 * Claude web and ChatGPT web declare no MCP UI extension: MCPJam is never
 * their MCP client. The Playground still draws their Apps; eval and Sessions
 * views, which leave `webClientApps` off, never mount a live copy.
 */
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { ActiveHostCapsResolverScope, useActiveHostCapsResolver } from "../active-host-client-capabilities-context";
import { hostSupportsWidgetRendering } from "@/lib/host-capabilities";
import type { HostConfigDtoV2 } from "@/lib/client-config-v2";

function Probe() {
  const resolveCaps = useActiveHostCapsResolver();
  return <span data-testid="renders">{String(hostSupportsWidgetRendering(resolveCaps("excalidraw")))}</span>;
}

function renders(args: { activeHost: Partial<HostConfigDtoV2> | null; hostStyle: string; webClientApps?: boolean }) {
  const { getByTestId, unmount } = render(
    <ActiveHostCapsResolverScope
      activeHost={args.activeHost as HostConfigDtoV2 | null}
      hostStyle={args.hostStyle}
      servers={null}
      webClientApps={args.webClientApps}
    >
      <Probe />
    </ActiveHostCapsResolverScope>,
  );
  const value = getByTestId("renders").textContent;
  unmount();
  return value;
}

const claudeWeb = { harness: "claude-web", hostStyle: "web-claude", clientCapabilities: {} };

describe("a web client's MCP Apps", () => {
  it("render in the Playground", () => {
    expect(renders({ activeHost: claudeWeb, hostStyle: "web-claude", webClientApps: true })).toBe("true");
    // Seeded from the template, with no saved client.
    expect(renders({ activeHost: null, hostStyle: "web-chatgpt", webClientApps: true })).toBe("true");
  });

  it("render for a web client saved as an agent loop with a non-web host style", () => {
    // A client with a computer attached may run Claude web as its agent loop, with no harness.
    const activeHost: Partial<HostConfigDtoV2> = { agentLoop: "claude-web", hostStyle: "mcpjam", clientCapabilities: {} };
    expect(renders({ activeHost, hostStyle: "mcpjam", webClientApps: true })).toBe("true");
  });

  it("do not render in a view that leaves the Playground's exception off, such as an eval run", () => {
    expect(renders({ activeHost: claudeWeb, hostStyle: "web-claude" })).toBe("false");
  });

  it("change nothing for a client that is not a web client", () => {
    const codexLike = { harness: "codex", hostStyle: "codex", clientCapabilities: { elicitation: {} } };
    expect(renders({ activeHost: codexLike, hostStyle: "codex", webClientApps: true })).toBe("false");
  });
});

describe("a Compare pane's own client scope", () => {
  function nested(outer: boolean | undefined) {
    const { getByTestId, unmount } = render(
      <ActiveHostCapsResolverScope activeHost={null} hostStyle="claude" servers={null} webClientApps={outer}>
        <ActiveHostCapsResolverScope activeHost={claudeWeb as HostConfigDtoV2} hostStyle="web-claude" servers={null}>
          <Probe />
        </ActiveHostCapsResolverScope>
      </ActiveHostCapsResolverScope>,
    );
    const value = getByTestId("renders").textContent;
    unmount();
    return value;
  }

  it("draws a web client's Apps inside the Playground", () => {
    expect(nested(true)).toBe("true");
  });

  it("does not inside a view that leaves the exception off", () => {
    expect(nested(undefined)).toBe("false");
  });
});
