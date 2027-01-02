import { expect, test } from "@playwright/test";
import {
  HOSTED_MRTR_DATA_PART_TYPE,
  HOSTED_MRTR_VERSION,
} from "../../shared/mrtr-continuation";
import { PROJECT_ID } from "../visual/app-data";
import { prepareApp } from "../visual/app-network";
import { sendPrompt } from "../visual/baselines";
import { ORGANIZATION_ID, server } from "../visual/product-data";
import { USER_PROMPT, weatherTurn } from "../visual/turn-data";
import { serveLiveConvex, type Answer } from "./convex";
import { COMPOSER, HOSTED, playgroundFixture } from "./fixture";
import { firstOf, held, judge } from "./verdict";

const playground = `/p/${PROJECT_ID}/playground`;
const isTurn = (url: string) => new URL(url).pathname === "/api/web/chat-v2";

/** Two accounts of one server each called the tool, and each call paused to ask. */
function twoQuestions() {
  const calls = [
    { toolCallId: "call_work", connectionId: "account_work" },
    { toolCallId: "call_home", connectionId: "account_home" },
  ];
  return [
    { type: "start", messageId: "msg_two_questions" },
    { type: "start-step" },
    ...calls.map(({ toolCallId }) => ({
      type: "tool-input-available",
      toolCallId,
      toolName: "get_weather",
      input: { city: "Lisbon" },
      dynamic: true,
    })),
    ...calls.map(({ toolCallId, connectionId }) => ({
      type: HOSTED_MRTR_DATA_PART_TYPE,
      transient: true,
      data: {
        kind: "input_required",
        version: HOSTED_MRTR_VERSION,
        continuationId: `question_${connectionId}`,
        serverId: server._id,
        serverName: "Weather",
        connectionId,
        toolCallId,
        method: "tools/call",
        operationLabel: "get_weather",
        round: 0,
        inputRequests: [
          {
            key: "unit",
            mode: "form",
            message: `Which unit for ${connectionId}?`,
            requestedSchema: {
              type: "object",
              properties: { unit: { type: "string", title: "Unit" } },
              required: ["unit"],
            },
          },
        ],
        expiresAt: Date.now() + 600_000,
      },
    })),
    { type: "finish-step" },
    { type: "finish", finishReason: "tool-calls" },
  ];
}

test("PH-07 an answer goes back to the call and account that asked", async ({ page, context }) => {
  const question = page.getByText("Which unit for account_work?");
  await judge(
    page,
    async () => {
      const fixture = playgroundFixture();
      await prepareApp(context, "light", { ...fixture, streams: { "/api/web/chat-v2": twoQuestions() } }, HOSTED);
      await page.goto(HOSTED + playground);
      await expect(page.getByRole("button", { name: "Servers Weather" })).toBeVisible();
      await sendPrompt(page, COMPOSER, USER_PROMPT, "/api/web/chat-v2");
      await expect(question).toBeVisible();
    },
    async () => {
      await page.getByRole("textbox", { name: /Unit/ }).fill("celsius");
      const answered = page.waitForRequest((request) => isTurn(request.url()));
      await page.getByRole("button", { name: /^(Accept|Submit|Send|Continue)$/ }).click();
      const { mrtrResume } = (await answered).postDataJSON();
      expect(mrtrResume.continuationId).toBe("question_account_work");
      test.info().annotations.push({
        type: "measured",
        description: `answered ${mrtrResume.toolCallId} as ${mrtrResume.connectionId ?? "no account"}`,
      });
      return mrtrResume.toolCallId === "call_work" && mrtrResume.connectionId === "account_work"
        ? "healthy"
        : "symptom";
    },
  );
});

const balance = (credits: number) => ({
  billingModel: "daily",
  freeDailyCreditsRemaining: credits,
  freeDailyCreditsTotal: 100,
  freeDailyPercentUsed: 100 - credits,
  freeDailyResetAt: Date.now() + 3_600_000,
  paidCreditsRemaining: 0,
});
const refusal = (organizationId: string) => ({
  status: 429,
  json: {
    code: "billing_limit_reached",
    message: "You're out of MCPJam credits.",
    organizationId,
    details: { organizationId },
  },
});

test("PH-08 Send unlocks when the organization's credits return", async ({ page, context }) => {
  const composer = page.getByTestId("chat-input-composer").getByRole("textbox");
  const send = page.getByRole("button", { name: "Send message", exact: true });
  const late = held<void>();
  await judge(
    page,
    async () => {
      const base = playgroundFixture();
      const queries: Record<string, Answer> = { ...base.queries, "billing:getCreditBalance": balance(50) };
      const fixture = { ...base, queries };
      const failures = await prepareApp(context, "light", fixture, HOSTED);
      const convex = await serveLiveConvex(context, fixture, failures);
      let turns = 0;
      await page.route("**/api/web/chat-v2", async (route) => {
        // First another organization's refusal, then this one's, already on its
        // way when the balance reads empty.
        if (turns++ === 0) return route.fulfill(refusal("another-organization"));
        await late.reply;
        return route.fulfill(refusal(ORGANIZATION_ID));
      });
      await page.goto(HOSTED + playground);
      await expect(page.getByRole("button", { name: "Servers Weather" })).toBeVisible();
      await sendPrompt(page, COMPOSER, USER_PROMPT, "/api/web/chat-v2");
      const close = page.getByRole("dialog").getByRole("button", { name: /close|not now|cancel|dismiss/i }).first();
      await close.click();
      await composer.fill("And tomorrow?");
      await expect(send).toBeEnabled();
      const second = page.waitForRequest((request) => isTurn(request.url()));
      await composer.press("Enter");
      await second;
      queries["billing:getCreditBalance"] = balance(0);
      convex.push();
      await page.waitForTimeout(500);
      const refused = page.waitForResponse((response) => isTurn(response.url()));
      late.release();
      await refused;
      await page.waitForTimeout(500);
      if (await page.getByRole("dialog").isVisible()) await close.click();
      await composer.fill("And the day after?");
      await expect(send, "an empty balance locks Send").toBeDisabled();
      queries["billing:getCreditBalance"] = balance(50);
      convex.push();
      await page.waitForTimeout(1_000);
    },
    async () => ((await send.isEnabled()) ? "healthy" : "symptom"),
  );
});
