import { z } from "zod";

const count = z.number().int().nonnegative().optional();
const harnessModelRequestReceiptZ = z.object({
  inlineSchemas: count,
  deferredDefinitions: count,
  references: count,
  inputTokens: count,
  outputTokens: count,
  cacheReadTokens: count,
  cacheWriteTokens: count,
});
export type HarnessModelRequestReceipt = z.infer<typeof harnessModelRequestReceiptZ>;

export const harnessFirstRequestZ = z.unknown().transform((value) =>
  harnessModelRequestReceiptZ.nullable().safeParse(value).data,
).optional();

export interface HarnessModelRequestAtPrompt {
  promptIndex: number;
  receipt?: HarnessModelRequestReceipt;
}
