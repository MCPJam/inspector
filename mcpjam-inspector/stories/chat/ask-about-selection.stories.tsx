import { useRef, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { Textarea } from "@mcpjam/design-system/textarea";
import {
  AskAboutSelection,
  quoteIntoDraft,
} from "@/components/chat-v2/thread/ask-about-selection";

/**
 * Highlight part of a reply to ask about it. The passage goes into the message
 * box as a quote; nothing is sent.
 */
const meta = {
  title: "Components/Chat/Ask about selection",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;

function Demo() {
  const rootRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState("");
  return (
    <div ref={rootRef} className="flex max-w-md flex-col gap-4 text-sm">
      <AskAboutSelection
        rootRef={rootRef}
        onAsk={(passage) => setDraft(quoteIntoDraft(passage, draft))}
      />
      <p data-assistant-reply="" className="leading-6">
        Your server answers the first call, then stalls because each request
        opens a new database pool. Reuse one pool and the timeouts stop.
      </p>
      <Textarea
        aria-label="Message"
        rows={5}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
    </div>
  );
}

export const HighlightToAsk: StoryObj = { render: () => <Demo /> };
