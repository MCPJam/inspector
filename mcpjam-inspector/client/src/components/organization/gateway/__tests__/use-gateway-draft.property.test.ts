import { checkProperty } from "@mcpjam/testing/property";
import { deferred, type Deferred } from "@mcpjam/testing/unit";
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { OrgModelProvider } from "@/hooks/use-org-model-config";
import type { GatewayTestResponse } from "../gateway-test-outcome";
import { useGatewayDraft } from "../use-gateway-draft";
import type { GatewayTestRequest } from "../use-gateway-connection-test";

type Test = {
  request: GatewayTestRequest;
  answer: Deferred<GatewayTestResponse>;
};
const sent = vi.hoisted(() => ({ tests: [] as unknown[] }));

vi.mock("../use-gateway-connection-test", () => ({
  useGatewayConnectionTest: () => (request: GatewayTestRequest) => {
    const test: Test = { request, answer: deferred() };
    sent.tests.push(test);
    return test.answer.promise;
  },
}));
vi.mock("../../../settings/SettingsDraftProvider", () => ({
  useSettingsDraft: () => {},
}));

const SAVED: OrgModelProvider = {
  providerKey: "saved",
  enabled: true,
  hasSecret: true,
  baseUrl: "https://saved.test",
  runtimeLocation: "cloud",
  apis: ["responses"],
  models: [{ nativeModelId: "kept" }],
};

const settled = new WeakMap<
  Deferred<GatewayTestResponse>,
  GatewayTestResponse
>();

const URLS = [
  "https://a.test",
  "https://b.test",
  "https://a.test/v1/",
  "https://b.test/v1",
];
const FAILED = { origin: "backend", apis: {}, models: [] } as const;
const reached = ({ baseUrl }: GatewayTestRequest): GatewayTestResponse => ({
  ...FAILED,
  reachable: true,
  status: 200,
  apis: { chatCompletions: { result: "ok" } },
  models: [{ nativeModelId: new URL(baseUrl).host }],
});

const onOpenChange = () => {};

it("shows a Test's answer only beside the address, key and side it tested", async () => {
  const report = await checkProperty(
    async (draw) => {
      // Shortening a failure runs this again, so the list starts over.
      sent.tests = [];
      const tests = sent.tests as Test[];
      let open = 0;
      const providers = [null, SAVED];
      const { result, rerender, unmount } = renderHook(
        ({ editProvider, isOpen }) =>
          useGatewayDraft({
            open: isOpen,
            onOpenChange,
            organizationId: "org-1",
            editProvider,
            isSaving: false,
          }),
        { initialProps: { editProvider: providers[0]!, isOpen: true } },
      );
      act(() => result.current.setBaseUrl(URLS[0]!));
      const steps = 4 + draw.choice(8);
      for (let step = 0; step < steps; step++) {
        const before = result.current;
        const doing = draw.pick([
          "test",
          "test",
          "test",
          "answer",
          "answer",
          "address",
          "key",
          "side",
          "from Inspector",
          "model",
          "reopen",
        ]);
        const pending = tests.filter(({ answer }) => !settled.has(answer));
        const answering = pending[draw.choice(Math.max(0, pending.length - 1))];
        await act(async () => {
          if (doing === "address") before.setBaseUrl(draw.pick(URLS));
          if (doing === "key") before.setSecret(draw.pick(["", "k1", "k2"]));
          if (doing === "side")
            before.setRuntime(draw.pick(["cloud", "local"]));
          if (doing === "model")
            before.setModels([
              ...before.models,
              { nativeModelId: `own-${step}` },
            ]);
          if (doing === "test") void before.runTest();
          if (doing === "from Inspector") before.testFromInspector();
          if (doing === "answer" && answering) {
            const reply = draw.pick<GatewayTestResponse>([
              reached(answering.request),
              reached(answering.request),
              { ...FAILED, reachable: false },
              {
                ...FAILED,
                reachable: true,
                refusal: { code: "endpoint_private", message: "Private" },
              },
              { error: "Too many tests" },
            ]);
            settled.set(answering.answer, reply);
            answering.answer.resolve(reply);
          }
        });
        if (doing === "reopen") {
          open += 1;
          rerender({ editProvider: providers[open % 2]!, isOpen: false });
          rerender({ editProvider: providers[open % 2]!, isOpen: true });
        }
        const now = result.current;
        const saved = providers[open % 2];
        if (doing === "reopen") {
          const kept = now.models.map(({ nativeModelId }) => nativeModelId);
          if (now.secret)
            return "opens with no key left over from another provider";
          if (
            now.baseUrl !== (saved?.baseUrl ?? "") ||
            String(kept) !== (saved ? "kept" : "")
          ) {
            return "opens as saved, or empty";
          }
          if (now.testing || now.outcome || now.dirty)
            return "opens with nothing going on";
        }
        draw.note(
          `${doing}: ${JSON.stringify([now.baseUrl, now.secret, now.runtime, now.testing, now.outcome?.title, now.models.map((m) => m.nativeModelId)])}`,
        );

        const last = tests.at(-1);
        const asked = last?.request;
        const same =
          asked?.baseUrl === now.baseUrl.trim() &&
          (asked.secret ?? "") === now.secret &&
          asked.runtimeLocation === now.runtime;
        const answered = !!last && settled.has(last.answer);
        // The saved key stays on MCPJam's side, so an Inspector can't Test with it.
        const needsKey =
          open % 2 === 1 && now.runtime === "local" && !now.secret;
        if (needsKey && doing === "test") {
          draw.saw("asks for the key");
          if (now.testing || now.tested) return "sends nothing without a key";
          if (now.outcome?.focus !== "secret")
            return "asks for the key it needs";
        }
        if (now.tested || (now.outcome && !needsKey)) {
          draw.saw("answer shown");
          if (!same || !answered) return "speaks only for what is typed now";
        }
        if (now.testing && (!same || answered))
          return "waits only for the latest Test";
        if (doing === "answer" && answering && answering !== last)
          draw.saw("late answer");
        const own = (models: typeof now.models) =>
          models.filter(({ nativeModelId }) => /own|kept/.test(nativeModelId))
            .length;
        const moved =
          doing === "answer" && answering === last && !!now.tested?.reachable;
        if (
          doing !== "reopen" &&
          !moved &&
          own(now.models) < own(before.models)
        ) {
          return "keeps models added by hand until another address answers";
        }
        if (
          now.asSaved &&
          (now.baseUrl !== SAVED.baseUrl ||
            now.secret ||
            now.runtime !== SAVED.runtimeLocation)
        ) {
          return "is as saved only unedited";
        }
        const reply = last && settled.get(last.answer);
        const works =
          !!reply && !("error" in reply) && reply.reachable && !reply.refusal;
        if (now.answered && !works)
          return "takes only an address that answered as working";
      }
      unmount();
    },
    { runs: 1_500, seed: 1 },
  );
  expect(report.saw["answer shown"]).toBeGreaterThan(100);
  expect(report.saw["late answer"]).toBeGreaterThan(100);
  expect(report.saw["asks for the key"]).toBeGreaterThan(20);
});

it("keeps models and APIs picked by hand until a Test answers from another address", async () => {
  await checkProperty(
    async (draw) => {
      sent.tests = [];
      const tests = sent.tests as Test[];
      const editProvider = draw.pick([null, SAVED]);
      const page = renderHook(() =>
        useGatewayDraft({
          open: true,
          onOpenChange,
          organizationId: "org-1",
          editProvider,
          isSaving: false,
        }),
      );
      const test = async (
        baseUrl: string,
        answer: (request: GatewayTestRequest) => GatewayTestResponse,
      ) => {
        act(() => page.result.current.setBaseUrl(baseUrl));
        await act(async () => {
          void page.result.current.runTest();
          const { request, answer: waiting } = tests.at(-1)!;
          waiting.resolve(answer(request));
        });
      };
      const bare = (request: GatewayTestRequest) => ({
        ...reached(request),
        apis: {},
      });
      await test("https://a.test", bare);
      act(() => page.result.current.setApis(["anthropicMessages"]));
      act(() => page.result.current.setModels([{ nativeModelId: "own" }]));
      const to = draw.pick([
        "https://a.test",
        "https://a.test/",
        "https://b.test",
      ]);
      const [how, answer] = draw.pick([
        ["answers", bare],
        ["does not answer", () => ({ ...FAILED, reachable: false })],
        [
          "refuses",
          (request: GatewayTestRequest) => ({
            ...bare(request),
            refusal: { code: "endpoint_private", message: "Private address" },
          }),
        ],
        ["cannot be tested", () => ({ error: "Too many tests" })],
      ] as [string, (request: GatewayTestRequest) => GatewayTestResponse][]);
      await test(to, answer);
      const { apis, models } = page.result.current;
      page.unmount();
      const kept = models.some(({ nativeModelId }) => nativeModelId === "own");
      draw.note(
        `${editProvider ? "saved" : "new"}, ${to} ${how}: ${apis}, ${JSON.stringify(models)}`,
      );
      const moved =
        !editProvider && how === "answers" && to === "https://b.test";
      if (kept === moved)
        return moved ? "starts the models over" : "keeps the models";
      if (apis.includes("anthropicMessages") === moved)
        return moved ? "starts the APIs over" : "keeps the APIs";
    },
    { everyCase: true, maxCases: 50 },
  );
});
