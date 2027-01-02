import { expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ConvexError } from "convex/values";
import { preparePosts, type PostStore } from "../SavedEventPosts";
import { defaultModeDraft, replayLimitNeedsInput } from "../events-conformance-draft";
import { EventsModeTriggerFields } from "../EventsModeTriggerFields";
import { savedPostUrl } from "@/shared/conformance-events-input";

const id = "events-3";
const saved = { checkId: id, version: "old", hasBody: true };
const draft = defaultModeDraft(
  true,
  { enabled: true, trigger: { kind: "url" } },
  undefined,
);
it("shows only masks and offers replacement and deletion", () => {
  const onChange = vi.fn();
  const remove = vi.fn();
  render(
    <EventsModeTriggerFields
      draft={draft}
      label="Poll"
      serverTools={[]}
      onChange={onChange}
      post={{ saved, loading: false, remove }}
    />,
  );
  expect(screen.queryByText("Event timeout")).toBeNull();
  fireEvent.click(screen.getByText("Timing"));
  fireEvent.change(screen.getByLabelText("Poll trigger delay (ms)"), { target: { value: "120" } });
  expect(onChange).toHaveBeenCalledWith({ triggerDelayMs: "120" });
  expect(screen.getByLabelText("Saved URL")).toHaveTextContent("••••••••");
  expect(screen.getByLabelText("Saved body")).toHaveTextContent("••••••••");
  fireEvent.click(screen.getByText("Replace"));
  expect(onChange).toHaveBeenCalledWith({
    replacingPost: "old",
    triggerUrl: "",
    triggerUrlBodyJson: "",
  });
  fireEvent.click(screen.getByText("Delete"));
  expect(remove).toHaveBeenCalledWith("old");
});
it("asks for a URL only when none is saved", () => {
  const filled = { ...draft, eventName: "order", replayLimit: "2" };
  expect(replayLimitNeedsInput(filled, false)).toBe(true);
  expect(replayLimitNeedsInput(filled, true)).toBe(false);
});
it("only passes references to the run, keeping custom headers transient", async () => {
  const store: PostStore = {
    saved: [],
    save: vi.fn().mockResolvedValue("new"),
    remove: vi.fn(),
  };
  const trigger = {
    kind: "url" as const,
    url: "https://secret.example/key",
    body: { key: "secret" },
    headers: { auth: "once" },
  };
  const inputs = { [id]: { eventName: "order", trigger } };
  const next = await preparePosts(store, inputs, { [id]: draft }, vi.fn());
  expect(store.save).toHaveBeenCalledWith({
    checkId: id,
    previous: null,
    url: trigger.url,
    body: JSON.stringify(trigger.body),
  });
  expect(next[id]?.trigger).toEqual({
    kind: "url",
    url: savedPostUrl(id, "new"),
    headers: trigger.headers,
  });
  store.saved = [{ ...saved, version: "new" }];
  expect(await preparePosts(store, next, { [id]: draft }, vi.fn())).toEqual(
    next,
  );
  expect(store.save).toHaveBeenCalledTimes(1);
  await expect(
    preparePosts(
      store,
      inputs,
      { [id]: { ...draft, replacingPost: "old" } },
      vi.fn(),
    ),
  ).rejects.toThrow();
});
it.each([
  [
    "names the check and gives the reason when the backend refuses a trigger",
    new ConvexError(
      "This check cannot use a POST URL trigger. Switch trigger mode.",
    ),
    "No Replay Without a Cursor. This check cannot use a POST URL trigger. Switch trigger mode.",
  ],
  [
    "keeps the general text when the save fails with no reason",
    new Error(
      "[CONVEX A(conformancePostsNode:save)] [Request ID: 0123456789abcdef] Server Error",
    ),
    "Could not save the POST trigger. Check the URL and JSON body, then try again.",
  ],
])("%s", async (_name, failure, message) => {
  const store: PostStore = {
    saved: [],
    save: vi.fn().mockRejectedValue(failure),
    remove: vi.fn(),
  };
  const onSaved = vi.fn();
  const trigger = { kind: "url" as const, url: "https://shop.example/emit" };
  const inputs = { [id]: { eventName: "order", trigger } };
  await expect(
    preparePosts(store, inputs, { [id]: draft }, onSaved),
  ).rejects.toThrow(new Error(message));
  expect(onSaved).not.toHaveBeenCalled();
});
