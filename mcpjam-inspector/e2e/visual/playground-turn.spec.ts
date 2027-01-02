import { expect, test } from "@chromatic-com/playwright";
import { emptyHostConfigInputV2 } from "@mcpjam/sdk/host-config/templates";
import { FIXED_TIME, PROJECT_ID } from "./app-data";
import { prepareApp, type AppFixture } from "./app-network";
import {
  expectAriaBaseline,
  expectTurnBaseline,
  sendPrompt,
} from "./baselines";
import { memberFixture, server } from "./product-data";
import { captureStableApp } from "./stable-snapshot";
import { ASSISTANT_TEXT, USER_PROMPT, weatherTurn } from "./turn-data";

// The member's project has its default client, with the Weather server. The
// id is shaped like a Convex id, so the Playground loads the client's config.
const MODEL_ID = "anthropic/claude-haiku-4.5";
const client = {
  hostId: "visualclient0000000000001",
  name: "Default client",
  hostConfigId: "visualconfig0000000000001",
  modelId: MODEL_ID,
  hostStyle: "mcpjam",
  serverCount: 1,
  ownerScope: "project",
  createdAt: FIXED_TIME,
  updatedAt: FIXED_TIME,
};
const fixture: AppFixture = {
  ...memberFixture,
  queries: {
    ...memberFixture.queries,
    "elicitations:listPendingElicitations": [],
    "hosts:listHosts": [client],
    "hosts:getHost": {
      hostId: client.hostId,
      name: client.name,
      config: {
        id: client.hostConfigId,
        schemaVersion: 2,
        ...emptyHostConfigInputV2({
          modelId: MODEL_ID,
          systemPrompt: "You are a helpful assistant with access to MCP tools.",
          serverIds: [server._id],
        }),
      },
    },
  },
  storage: {
    // Connecting the project's servers on open is a per-device preference
    // (`AUTO_CONNECT_SERVERS_KEY` in the preferences store), off by default.
    "mcpjam-auto-connect-servers": "true",
    // The one-time Conformance card opens on a timer, so it races the capture.
    "mcpjam:conformance-spotlight:status": "dismissed",
  },
  // After a turn that called a tool, the Playground looks for an earlier
  // similar prompt; null is "none found".
  actions: { "chatSessionPromote:findSimilarPlaygroundPrompt": null },
  streams: { "/api/web/chat-v2": weatherTurn },
  // The new chat has no saved history row yet.
  statuses: { "/api/web/chat-history/detail": 404 },
  responses: {
    ...memberFixture.responses,
    "/api/web/chat-history/detail": {
      ok: false,
      code: "NOT_FOUND",
      message: "Chat session not found",
    },
  },
};
const screens = {
  "playground-wide": { width: 1440, height: 900 },
  "playground-narrow": { width: 390, height: 844 },
};

for (const theme of ["light", "dark"] as const) {
  for (const [screen, viewport] of Object.entries(screens)) {
    test(`product ${theme}: ${screen}`, async ({
      page,
      context,
      baseURL,
    }, testInfo) => {
      await page.setViewportSize(viewport);
      const failures = await prepareApp(context, theme, fixture, baseURL);
      page.on("pageerror", (error) => failures.push(error.message));
      await page.clock.setFixedTime(FIXED_TIME);
      await page.goto(`/p/${PROJECT_ID}/playground`);
      await expect(
        page.getByRole("button", { name: "Servers Weather" }),
      ).toBeAttached();
      const turn = await sendPrompt(
        page,
        "Try a prompt that could call your tools...",
        USER_PROMPT,
        "/api/web/chat-v2",
      );
      await expect(page.getByText(ASSISTANT_TEXT)).toBeVisible();
      await captureStableApp(page, testInfo, screen, theme, failures);
      if (theme === "light") {
        expectTurnBaseline(turn, "playground");
        await expectAriaBaseline(page, screen);
      }
    });
  }
}
