import { z } from "zod";

export const hostedRunLaunchIdentitySchema = z.object({
  projectId: z.string().min(1).optional(),
  suiteId: z.string().min(1).optional(),
  environmentId: z.string().min(1).optional(),
}).passthrough();
