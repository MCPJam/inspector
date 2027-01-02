import {
  ToggleGroup,
  ToggleGroupItem,
} from "@mcpjam/design-system/toggle-group";
import type {
  ModelVisibleMcpToolResults,
  ModelVisibleStructuredContent,
} from "@mcpjam/sdk/host-config";
import {
  getModelVisibleStructuredContent,
  setModelVisibleStructuredContent,
  RESULT_RULES,
} from "@/lib/model-visible-structured-content";
import { TRI_SELECTOR_ACTIVE_CLASSES } from "./primitives";

const LABEL = "Tool results sent to the model";

// Worded in the spec's terms: a tool result's three parts are `content`,
// `structuredContent` and `_meta`.
const DESCRIPTIONS: Record<ModelVisibleStructuredContent | "default", string> =
  {
    default:
      "Use the runtime default. Plain tools and Apps can send different fields.",
    fallback:
      "The model gets content, or structuredContent when content is empty.",
    preferred:
      "The model gets structuredContent, or content when there is none.",
    both: "The model gets content and structuredContent, each once.",
  };

/**
 * Which parts of a tool result the model sees
 * (`modelVisibleMcpToolResults.structuredContent`). The default writes
 * absence, so a client that never touches this keeps hashing as before.
 */
export function ToolResultStructuredContentField({
  policy,
  disabled,
  onChange,
}: {
  policy: ModelVisibleMcpToolResults | undefined;
  disabled: boolean;
  onChange: (next: ModelVisibleMcpToolResults | undefined) => void;
}) {
  const rule = getModelVisibleStructuredContent(policy);
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/60 pt-2.5">
      <div className="min-w-40 flex-1">
        <span className="text-[12px] font-medium">{LABEL}</span>
        <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">
          {DESCRIPTIONS[rule ?? "default"]}
        </p>
      </div>
      <ToggleGroup
        type="single"
        size="sm"
        variant="outline"
        className="shrink-0"
        value={rule ?? "default"}
        onValueChange={(selected) => {
          const choice = RESULT_RULES.find(({ value }) => value === selected);
          if (choice)
            onChange(
              setModelVisibleStructuredContent(
                policy,
                choice.value === "default" ? undefined : choice.value,
              ),
            );
        }}
        disabled={disabled}
        aria-label={LABEL}
      >
        {RESULT_RULES.map(({ value, label }) => (
          <ToggleGroupItem
            key={value}
            value={value}
            aria-label={label}
            className={`h-7 flex-none px-2.5 text-xs ${TRI_SELECTOR_ACTIVE_CLASSES}`}
          >
            {label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}
