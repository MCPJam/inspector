import { z } from "zod";

/**
 * Result of one MCP extension probe run against one client, as written by the
 * prober (`src/extension-probe-result.ts` in MCPJam/prober). The shape is
 * specified in Kestral KES-1314: change it there first, then here and in the
 * prober, so the three agree.
 *
 * The host catalog carries these per host (`extensionProbeResults`) so a probe
 * re-run updates caniuse.dev by republishing the catalog, with no table to
 * edit by hand.
 */

export const EXTENSION_KEYS = [
  "tasks",
  "skills",
  "events",
  "client-credentials",
] as const;

export type ExtensionKey = (typeof EXTENSION_KEYS)[number];

export const EXTENSION_SUPPORT_LEVELS = [
  "supported",
  "partial",
  "beta",
  "unsupported",
  "untested",
] as const;

/**
 * - `supported`: used natively, every MUST check passed
 * - `partial`: used, but a MUST check failed or only a fallback path worked
 * - `beta`: works only with a vendor flag or preview turned on
 * - `unsupported`: the probe ran; the client neither advertised nor used it
 * - `untested`: no completed run for this client and version
 */
export type ExtensionSupportLevel = (typeof EXTENSION_SUPPORT_LEVELS)[number];

export type ExtensionCheck = {
  /** Stable id, e.g. "advertised", "tasks/get", "error:unknown-task". */
  id: string;
  /** True when the pinned spec makes this a MUST. */
  required: boolean;
  outcome: "pass" | "fail" | "unexercised";
  note?: string;
};

export type ExtensionProbeResult = {
  extension: ExtensionKey;
  /** Upstream commit the probe checks against. */
  specRevision: string;
  /** From initialize clientInfo; null when the client sent none. */
  client: { name: string; version: string } | null;
  /** null when the client sent no capabilities to read. */
  advertised: boolean | null;
  checks: ExtensionCheck[];
  level: ExtensionSupportLevel;
  /** One line per difference from the spec. Non-empty when level is "partial". */
  deviations: string[];
  /** The flag or preview that had to be on. Set when level is "beta". */
  betaFlag: string | null;
  /** ISO 8601. */
  testedAt: string;
  /** Link to the probe run, or null when not filed. */
  runUrl: string | null;
};

/**
 * Catalog wire schema for one result. Strict about the fields a reader shows
 * (level, evidence) so a malformed row fails the whole catalog parse and the
 * caller falls back to the bundled snapshot, as for every other catalog key.
 */
export const extensionProbeResultSchema = z
  .object({
    extension: z.enum(EXTENSION_KEYS),
    specRevision: z.string(),
    client: z.object({ name: z.string(), version: z.string() }).nullable(),
    advertised: z.boolean().nullable(),
    checks: z.array(
      z.object({
        id: z.string(),
        required: z.boolean(),
        outcome: z.enum(["pass", "fail", "unexercised"]),
        note: z.string().optional(),
      })
    ),
    level: z.enum(EXTENSION_SUPPORT_LEVELS),
    deviations: z.array(z.string()),
    betaFlag: z.string().nullable(),
    testedAt: z.iso.datetime({ offset: true }),
    runUrl: z.string().nullable(),
  })
  .superRefine((result, ctx) => {
    // A partial or beta chip without its explanation reads as a bare verdict.
    if (
      result.level === "partial" &&
      !result.deviations.some((line) => line.trim())
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["deviations"],
        message: "A partial result needs at least one deviation.",
      });
    }
    if (result.level === "beta" && !result.betaFlag?.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["betaFlag"],
        message: "A beta result needs the flag name.",
      });
    }
  }) satisfies z.ZodType<ExtensionProbeResult>;
