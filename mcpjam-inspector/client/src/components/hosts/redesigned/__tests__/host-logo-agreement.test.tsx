import { describe, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { emptyHostConfigInputV2 } from "@/lib/client-config-v2";
import { ClientMultiSelect } from "@/components/hosts/client-multi-select";
import { getHostLogoSrc, UNKNOWN_HOST_LOGO } from "@/lib/host-ui-metadata";
import { buildRedesignedHostCanvas } from "../canvas/canvasBuilder";
import { HostMatrixCard } from "../canvas/HostCapabilityMatrix";
import { HOST_MATRIX_NODE_ID, type HostMatrixNodeData } from "../types";

vi.mock("@/stores/preferences/preferences-provider", () => ({
  usePreferencesStore: (selector: (state: { themeMode: "light" }) => unknown) =>
    selector({ themeMode: "light" }),
}));

function canvasImage(name: string, hostStyle: string, clientInfoName: string) {
  const draft = emptyHostConfigInputV2({ hostStyle });
  draft.mcpProfile = {
    profileVersion: 1,
    initialize: { clientInfo: { name: clientInfoName, version: "1.0.0" } },
  };
  const { nodes } = buildRedesignedHostCanvas(
    {
      hostName: name,
      draft,
      savedSnapshotId: "snap",
      isDirty: false,
      projectServers: [],
    },
    [],
  );
  const data = nodes.find((node) => node.id === HOST_MATRIX_NODE_ID)
    ?.data as HostMatrixNodeData;
  const { container } = render(
    <HostMatrixCard
      {...data}
      themeMode="light"
      selectedNodeId={null}
      onSelectNode={() => {}}
    />,
  );
  return container.querySelector(".hp-glyph-img");
}

function listLogo(name: string, hostStyle: string) {
  const { container } = render(
    <ClientMultiSelect
      hosts={[
        {
          hostId: "host-1",
          name,
          hostStyle,
          hostConfigId: "config-1",
          modelId: "model-1",
          serverCount: 0,
          createdAt: 1,
          updatedAt: 1,
        },
      ]}
      value={["host-1"]}
      onChange={() => {}}
    />,
  );
  return container.querySelector("img")?.getAttribute("src");
}

// List rows carry no clientInfo, so a canvas that read it would disagree.
describe("the canvas and the client list show one logo per client", () => {
  it.each([
    ["Cursor (Grok Build)", "mcpjam", "Grokbot", getHostLogoSrc("cursor")],
    ["Grokbot", "mcpjam", "Cursor", getHostLogoSrc("grokbot")],
    ["Cursor staging", "chatgpt", "Cursor", getHostLogoSrc("chatgpt")],
    ["Team bot", "mcpjam", "claude-ai", getHostLogoSrc("mcpjam")],
    ["Team bot", "retired-style", "claude-ai", UNKNOWN_HOST_LOGO],
  ])("%s, style %s, clientInfo %s", (name, hostStyle, clientInfo, logo) => {
    const image = canvasImage(name, hostStyle, clientInfo);
    expect(image?.getAttribute("src")).toBe(logo);
    // The generic mark is a black file, invisible on the dark card as it is.
    expect(image?.classList.contains("dark:invert")).toBe(
      logo === UNKNOWN_HOST_LOGO,
    );
    expect(listLogo(name, hostStyle)).toBe(logo);
  });
});
