import { z } from "zod";

/** Where an AI-assisted Markdown case was authored from; not an import claim. */
export const caseSourceSchema = z
  .object({
    format: z.enum(["markdown", "json", "csv"]),
    method: z.literal("ai"),
    fileName: z.string().min(1).max(255),
    fileHash: z.string().regex(/^[a-f0-9]{64}$/),
    excerpt: z
      .string()
      .min(1)
      .max(100 * 1024),
    startLine: z.number().int().positive(),
    endLine: z.number().int().positive(),
    extractorVersion: z.string().min(1).max(100),
  })
  .strict()
  .refine(
    (source) => source.endLine >= source.startLine,
    "Invalid source line range"
  );
export type CaseSource = z.infer<typeof caseSourceSchema>;

/**
 * The session a case was compiled from (`propose_eval_case`,
 * `propose_eval_cases`). The backend authorizes the session as its own save
 * actions do and records `chat_import` provenance on the case's first
 * revision. Mirrors `chatSessionCaseSourceValidator` in mcpjam-backend's
 * `convex/lib/caseSourceSession.ts`.
 */
export const sessionCaseSourceSchema = z
  .object({
    /** The session's id, or the chat's own `chatSessionId`. */
    chatSessionId: z.string().min(1).max(256),
    /** The prompt the case was compiled from, counting from 0. */
    promptIndex: z.number().int().nonnegative().optional(),
    /** The author's acknowledgement for a User Testing session. */
    contentTransferAcknowledged: z.boolean().optional(),
  })
  .strict();
export type SessionCaseSource = z.infer<typeof sessionCaseSourceSchema>;

/** A case create's `source`: a Markdown authoring source, or a session. */
export const caseCreateSourceSchema = z.union([
  caseSourceSchema,
  sessionCaseSourceSchema,
]);
export type CaseCreateSource = z.infer<typeof caseCreateSourceSchema>;
