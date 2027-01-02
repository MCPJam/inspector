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
 * Hosts the prober serves run pages from. Its runs live at
 * `https://<host>/runs/<code>` (`runReadPath` in MCPJam/prober). Add a host
 * here before the prober moves to it, or its links read as unfiled.
 */
export const PROBER_RUN_HOSTS: ReadonlyArray<string> = [
  "prober.ignaciojimenezrocabado.workers.dev",
];

/**
 * `value` when it is an https run page on a prober host, otherwise null. A
 * catalog row is rendered as a link, so anything else is never trusted as an
 * href.
 */
export function proberRunUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // Not `URL.canParse`: caniuse.dev runs this in browsers (Safari < 17) that
  // lack it, and a throw here would take the whole matrix down.
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const onProber =
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    PROBER_RUN_HOSTS.includes(url.hostname) &&
    /^\/runs\/[^/]+$/.test(url.pathname);
  return onProber ? url.href : null;
}

/**
 * Wire schema for one result.
 *
 * - An unknown `level` reads as `untested`, so a newer prober level never
 *   claims support an older reader can't describe.
 * - A `runUrl` that isn't a prober run page reads as null: the row stays, the
 *   link goes.
 * - An unknown `extension`, a partial row with no deviation, a beta row with
 *   no flag name, or an unparseable `testedAt` fails this schema. The catalog
 *   drops such a row rather than the whole catalog (`extensionProbeResults`
 *   in `catalog-schema.ts`).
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
    level: z.enum(EXTENSION_SUPPORT_LEVELS).catch("untested"),
    deviations: z.array(z.string()),
    betaFlag: z.string().nullable(),
    testedAt: z.iso.datetime({ offset: true }),
    runUrl: z.unknown().transform(proberRunUrl),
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
  }) satisfies z.ZodType<ExtensionProbeResult, unknown>;

/**
 * A host's results as the catalog carries them: each row that fails
 * {@link extensionProbeResultSchema} is dropped, so one bad row never sends
 * every reader back to the bundled snapshot.
 */
export const extensionProbeResultsSchema = z
  .array(z.unknown())
  .transform((rows) =>
    rows.flatMap((row) => {
      const parsed = extensionProbeResultSchema.safeParse(row);
      return parsed.success ? [parsed.data] : [];
    })
  );
