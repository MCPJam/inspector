import { afterEach, expect, it, vi } from "vitest";
const fetcher = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session-token", () => ({ authFetch: fetcher }));
import { createThreadAppApi, type ThreadAppHandle } from "../thread-app-api";
import { driveOwnedPluginMrtr } from "@/lib/apis/owned-plugin-mrtr";
import { composerFormStore } from "@/components/elicitation/composer-form-store";
import { logPluginExtensionIssue } from "@/lib/plugin-extension-logs";

/** The page whose composer a legacy form an App asks for waits in. */
const forms = composerFormStore.instanceFor({});
// The surface's requests, as the page's services supply them.
const requests = {
  authFetch: fetcher,
  driveOwnedPluginMrtr,
  telemetry: { logIssue: logPluginExtensionIssue },
};
const scope = {
  projectId: "p",
  hostId: "h",
  threadId: "t",
  pluginWorkspace: { version: 1 as const, workspaceId: "w" },
};
const handle = {
  instanceToken: "a".repeat(43),
  instanceId: "instance",
  generation: 1,
  operationId: "op",
  resourceUri: "ui://a",
  toolTitle: "App",
  appToolsEnabled: true,
  widgetContent: { html: "" },
} satisfies ThreadAppHandle;
afterEach(() => vi.clearAllMocks());
it("blocks only new invocations while the existing operation finishes normally", async () => {
  let allowed = true,
    finish!: (value: Response) => void;
  fetcher.mockImplementation(async (url: string) =>
    url.endsWith("/renew")
      ? Response.json({ status: "renewed" })
      : new Promise<Response>((resolve) => {
          finish = resolve;
        }),
  );
  const api = createThreadAppApi(requests, scope, "", () => allowed);
  const pending = api.invoke(handle, new AbortController().signal, vi.fn(), forms, {
    name: "review",
    arguments: {},
  });
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  allowed = false;
  await expect(
    api.invoke(handle, new AbortController().signal, vi.fn(), forms, {
      name: "second",
      arguments: {},
    }),
  ).rejects.toThrow();
  expect(
    fetcher.mock.calls.filter(([url]) => String(url).endsWith("/call")),
  ).toHaveLength(1);
  finish(
    Response.json({
      status: "completed",
      result: { content: [{ type: "text", text: "original result" }] },
    }),
  );
  await expect(pending).resolves.toMatchObject({
    content: [{ text: "original result" }],
  });
});
