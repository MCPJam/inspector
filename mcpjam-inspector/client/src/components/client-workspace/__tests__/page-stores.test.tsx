import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { createStore } from "zustand/vanilla";
import {
  definePageStore,
  PageStoresProvider,
  usePageStore,
  usePageStoreApi,
} from "../page-stores";

const draftStore = definePageStore("composer draft", () =>
  createStore<{ draft: string }>(() => ({ draft: "" })),
);

function Composer({ page }: { page: string }) {
  const draft = usePageStore(draftStore, (state) => state.draft);
  const store = usePageStoreApi(draftStore);
  return (
    <input
      aria-label={`${page} composer`}
      value={draft}
      onChange={(event) => store.setState({ draft: event.target.value })}
    />
  );
}

function DraftPreview({ page }: { page: string }) {
  const draft = usePageStore(draftStore, (state) => state.draft);
  return <output aria-label={`${page} preview`}>{draft}</output>;
}

describe("page stores", () => {
  it("give each page its own instance, shared within the page", () => {
    render(
      <>
        <PageStoresProvider>
          <Composer page="left" />
          <DraftPreview page="left" />
        </PageStoresProvider>
        <PageStoresProvider>
          <Composer page="right" />
          <DraftPreview page="right" />
        </PageStoresProvider>
      </>,
    );
    fireEvent.change(screen.getByLabelText("left composer"), {
      target: { value: "Plan a trip" },
    });
    expect(screen.getByLabelText("left preview")).toHaveTextContent(
      "Plan a trip",
    );
    expect(screen.getByLabelText("right composer")).toHaveValue("");
    expect(screen.getByLabelText("right preview")).toHaveTextContent("");
  });
});
