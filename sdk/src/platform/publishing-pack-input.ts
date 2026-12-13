import { z } from "zod";
export const publishingPackEditsSchema = z.strictObject({
  listing: z
    .strictObject({
      displayName: z.string().max(8000).optional(),
      subtitle: z.string().max(8000).optional(),
      description: z.string().max(8000).optional(),
      version: z.string().max(8000).optional(),
      publisher: z.string().max(8000).optional(),
      websiteUrl: z.string().max(8000).optional(),
      supportUrl: z.string().max(8000).optional(),
      privacyUrl: z.string().max(8000).optional(),
      termsUrl: z.string().max(8000).optional(),
      releaseNotes: z.string().max(8000).optional(),
      demoUrl: z.string().max(8000).optional(),
      reviewerInstructions: z.string().max(8000).optional(),
      iconPath: z.string().max(8000).optional(),
      countries: z.array(z.string().max(100)).max(300).optional(),
    })
    .optional(),
  cases: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(160),
        kind: z.enum(["positive", "negative"]),
        description: z.string().max(8000),
        prompt: z.string().max(8000),
        expected: z.string().max(8000),
        tools: z.array(z.string().max(256)).max(200),
      })
    )
    .max(100)
    .optional(),
  approvedMediaIds: z.array(z.string().max(200)).max(100).optional(),
  icon: z
    .strictObject({
      filename: z.string().min(1).max(160),
      base64: z.string().min(1).max(1398104),
    })
    .optional(),
});
