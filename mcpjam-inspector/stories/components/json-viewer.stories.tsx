import type { Meta, StoryObj } from "@storybook/react-vite";
import { JsonEditor } from "@/components/ui/json-editor";
import { ThemePair } from "../_support/theme-pair";

/**
 * The JSON viewer. When to use it is on the Overview page (JsonViewer.mdx).
 */
const meta = {
  title: "Components/JSON viewer",
  component: JsonEditor,
  parameters: { layout: "padded" },
  args: {
    value: {
      query: "MCPJam Swarms",
      limit: 5,
      filters: { section: ["docs", "changelog"], includeDrafts: false },
      cursor: null,
    },
    viewOnly: true,
    collapsible: true,
    defaultExpandDepth: 2,
  },
} satisfies Meta<typeof JsonEditor>;

export default meta;
type Story = StoryObj<typeof meta>;

const toolResult = {
  content: [
    {
      type: "text",
      text: "Title: What you can test\nLink: https://docs.mcpjam.com/index#what-you-can-test\nPage: index\nContent: Run your server against real clients, then grade every tool call against the cases you wrote.",
    },
    {
      type: "text",
      text: "Title: MCPJam API\nLink: https://docs.mcpjam.com/reference/public-api\nPage: reference/public-api",
    },
  ],
  isError: false,
};

/** Tool arguments, read-only: the chat transcript's Input. */
export const Arguments: Story = {
  render: (args) => (
    <div className="max-w-md rounded-md border border-border/30 bg-muted/20">
      <JsonEditor {...args} height="100%" className="p-2 text-[11px]" />
    </div>
  ),
};

/** A long result: nested objects fold and long strings truncate. */
export const LongResult: Story = {
  args: { value: toolResult, collapseStringsAfterLength: 80 },
  render: (args) => (
    <div className="max-h-72 max-w-md overflow-auto rounded-md border border-border/30 bg-muted/20">
      <JsonEditor {...args} height="100%" className="p-2 text-[11px]" />
    </div>
  ),
};

/** With the toolbar: copy, and the view and edit toggle. */
export const WithToolbar: Story = {
  args: { viewOnly: false, readOnly: true, height: 260 },
  render: (args) => (
    <div className="max-w-md">
      <JsonEditor {...args} />
    </div>
  ),
};

/** Light and dark. */
export const LightAndDark: Story = {
  globals: { theme: "light" },
  parameters: { layout: "fullscreen" },
  args: { value: toolResult, collapseStringsAfterLength: 80 },
  render: (args) => (
    <ThemePair className="[&>*:not(p)]:max-w-md">
      <div className="rounded-md border border-border/30 bg-muted/20">
        <JsonEditor {...args} height="100%" className="p-2 text-[11px]" />
      </div>
    </ThemePair>
  ),
};
