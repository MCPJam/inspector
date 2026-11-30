import { chromium, type Page } from "playwright";
import { expect, it, vi } from "vitest";
import type { HarnessPresentation } from "../../../../shared/unattended-workspace";
import { readRunAppCatalog } from "../../../services/run-app-catalog";
import { isChromiumInstalled } from "../../mcp-app-browser-harness";
import { HARNESS_PAGE_BUNDLE } from "../HarnessPageBundle.generated";

const chromiumInstalled = await isChromiumInstalled();

function publish(page: Page, presentation: HarnessPresentation) {
  return page.evaluate((snapshot) => {
    const host = globalThis as typeof globalThis & {
      __mcpjamHarness: { updatePresentation(value: HarnessPresentation): void };
    };
    host.__mcpjamHarness.updatePresentation(snapshot);
  }, presentation);
}

it.runIf(chromiumInstalled)("shows both App entrypoint groups before any driver action", async () => {
  const browser = await chromium.launch({ args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 640 } });
    const dispatch = vi.fn();
    await page.exposeBinding("__mcpjamSessionIntent", (_source, payload: unknown) => {
      dispatch(payload);
    });
    await page.addScriptTag({ content: HARNESS_PAGE_BUNDLE });
    const sharedWorkspace = { id: "workspace" };
    const listTools = vi.fn(async (serverId: string) => {
      if (serverId === "unreachable") throw new Error("Connection failed");
      if (serverId === "echo") return { tools: [] };
      return { tools: [
        { name: "library", title: "Parts library", kind: "global" },
        { name: "details", title: "Part details", kind: "thread" },
      ].map(({ name, title, kind }) => ({
        name, title, inputSchema: { type: "object" as const },
        _meta: {
          ui: { resourceUri: `ui://${name}` },
          "openai/ui": { entrypoints: [{ type: kind }] },
        },
      })) };
    });
    const appCatalog = await readRunAppCatalog(
      { listTools, getInitializationInfo: () => undefined },
      [
        { id: "apps", name: "Parts" },
        { id: "echo", name: "Echo" },
        { id: "unreachable", name: "Unavailable" },
      ],
      { hostStyle: "chatgpt" },
    );
    await publish(page, { sharedWorkspace, appCatalog });
    const library = page.getByRole("button", { name: "Parts library" });
    expect(await library.isVisible()).toBe(true);
    expect(await page.getByText("Couldn't load Unavailable Apps").isVisible()).toBe(true);
    await page.getByRole("button", { name: "Retry" }).click();
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledWith({
      workspaceId: "workspace",
      intent: { kind: "retry-discovery", serverId: "unreachable" },
    }));
    expect(await page.getByRole("button", { name: "Open a panel" }).isVisible()).toBe(false);
    await page.getByRole("button", { name: "Show side panel" }).click();
    await page.getByRole("button", { name: "Open a panel" }).click();
    expect(await page.getByRole("menuitem", { name: "Part details" }).isVisible()).toBe(true);
    await page.keyboard.press("Escape");

    await page.setViewportSize({ width: 540, height: 640 });
    expect(await library.isVisible()).toBe(false);
    await page.getByRole("button", { name: "Open App sidebar" }).click();
    expect(await library.isVisible()).toBe(true);
    await page.getByRole("button", { name: "Close App sidebar" }).click();
    expect(await library.isVisible()).toBe(false);

    await publish(page, {
      sharedWorkspace,
      appCatalog: { servers: [{ serverId: "echo", name: "Echo", entries: [] }] },
    });
    expect(await page.getByRole("region", { name: "Apps" }).count()).toBe(0);
  } finally {
    await browser.close();
  }
}, 30_000);
