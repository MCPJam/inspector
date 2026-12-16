import reviewed from "./marker-receipts.json";
import { z } from "zod";

export const markerFields = ["content", "structuredContent", "_meta"] as const;
type Field = (typeof markerFields)[number];

const receipt = z.strictObject({
  trialId: z.uuid(),
  issuedAt: z.iso.datetime(),
  matched: z
    .array(z.enum(markerFields))
    .min(1)
    .refine((fields) => new Set(fields).size === fields.length),
});

const label = z.string().trim().min(1);
export const markerSeries = z.strictObject({
  hostId: label,
  version: label,
  model: label,
  mode: z.enum(["direct", "code"]),
  receipts: z
    .array(receipt)
    .length(10)
    .refine(
      (rows) => new Set(rows.map((row) => row.trialId)).size === rows.length,
    ),
});

export type MarkerSeries = z.infer<typeof markerSeries>;

// Add reviewed plain-tool receipts in marker-receipts.json. Keep a single version,
// model and execution mode per series. Never infer results from host defaults.
export const markerCatalog = z.array(markerSeries).refine((series) => {
  const ids = series.flatMap((run) => run.receipts.map((row) => row.trialId));
  return new Set(ids).size === ids.length;
}, "A trial cannot be reused across clients or modes");

export const reviewedSeries = markerCatalog.parse(reviewed);

export function markerResult({ receipts }: MarkerSeries, field: Field) {
  const hits = receipts.filter((row) => row.matched.includes(field)).length;
  return hits === 0
    ? "Not observed across 10 controlled trials"
    : `Observed in ${hits} of 10 controlled trials`;
}
