import { tool as aiTool, type Tool, type ToolExecuteFunction } from "ai";
import type { z } from "zod";
import type { ToolSkill } from "../../shared/tool-skill.js";

/**
 * Skill tools always have executors; keep their schema and context types.
 *
 * `skillForInput` names the skill a call addresses, for the call's trace span
 * (`shared/tool-skill.ts`). It sees only input the tool's own schema accepts,
 * so malformed input names no skill. Every wrapper copies a tool by spread,
 * so `_skillForInput` reaches the trace wrappers as `_toolOrigin` does.
 */
export function skillTool<
  INPUT,
  OUTPUT,
  CONTEXT extends Record<string, unknown>,
>(
  definition: Tool<INPUT, OUTPUT, CONTEXT> & {
    inputSchema: z.ZodType<INPUT>;
    execute: ToolExecuteFunction<INPUT, OUTPUT, CONTEXT>;
  },
  skillForInput?: (input: INPUT) => ToolSkill | undefined,
) {
  const schema = definition.inputSchema;
  return Object.assign(aiTool(definition), {
    _toolOrigin: "builtin" as const,
    ...(skillForInput
      ? {
          _skillForInput: (input: unknown): ToolSkill | undefined => {
            const parsed = schema.safeParse(input);
            return parsed.success ? skillForInput(parsed.data) : undefined;
          },
        }
      : {}),
  });
}
