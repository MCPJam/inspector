import { z } from "zod";

export const modelVisibilityEvidenceSchema = z.object({
  fixtureVersion: z.literal(1),
  testedVersion: z.string(),
  testedOn: z.string(),
  sourceUrl: z.string().startsWith("https://github.com/MCPJam/prober/blob/"),
  path: z.enum(["direct", "code-full-value"]),
  evidence: z.enum(["captured-input", "reply", "intermediate"]),
  cases: z.array(z.enum([
    "content",
    "structured",
    "both",
    "image",
    "image-and-structured",
    "empty",
    "no-echo",
    "ungraded",
    "truncated",
    "untested",
  ])).length(9),
  resultMeta: z.enum(["captured-absence", "no-echo", "ungraded"]),
});

export type ModelVisibilityEvidence = z.infer<typeof modelVisibilityEvidenceSchema>;
