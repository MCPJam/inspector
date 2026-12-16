import type { UiToolDefinition } from "@/lib/webmcp/ui-tools-registry";
import { okResult, PUBLISH_NATIVE } from "@/lib/webmcp/groups/shared";

/** No identifiers are accepted: these actions belong to the selected result. */
export function buildSourceSessionTools({
  showSource,
  openSource,
}: {
  showSource: () => void;
  openSource?: () => void;
}): UiToolDefinition[] {
  const actions = [
    {
      name: "ui_eval_view_source",
      description:
        "Show the original persona and goal for the selected result. Never starts a run.",
      run: showSource,
      mayNavigate: false,
    },
    ...(openSource
      ? [
          {
            name: "ui_eval_open_source_session",
            description:
              "Open the selected result's source session. Browser Back returns to this result. Never starts a run.",
            run: openSource,
            mayNavigate: true,
          },
        ]
      : []),
  ];
  return actions.map(({ name, description, run, mayNavigate }) => ({
    name,
    description,
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    readOnly: true,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    nativePublication: PUBLISH_NATIVE,
    mayNavigate,
    execute: async () => {
      run();
      return okResult({ opened: true });
    },
  }));
}
