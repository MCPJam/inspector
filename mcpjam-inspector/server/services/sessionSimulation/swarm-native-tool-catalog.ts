import type { ToolSet } from "ai";

export function buildSwarmNativeBuiltInTools({
  hostTools,
  computerWidgetTools,
  viewTools,
  includeMountedTools,
}: {
  hostTools: ToolSet | undefined;
  computerWidgetTools: ToolSet;
  viewTools: ToolSet;
  includeMountedTools: boolean;
}): ToolSet | undefined {
  if (!includeMountedTools) return hostTools;
  const tools = {
    ...(hostTools ?? {}),
    ...computerWidgetTools,
    ...viewTools,
  };
  return Object.keys(tools).length > 0 ? tools : undefined;
}
