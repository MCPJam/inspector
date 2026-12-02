import { z } from "zod";

/**
 * Wire references. A handle names an object that lives in the driver; a
 * callback names a function that lives in the client and is invoked through
 * `callback.invoke`.
 */
export const handleRef = z
  .object({ $handle: z.string() })
  .strict()
  .meta({ id: "HandleRef" });
export const callbackRef = z
  .object({ $callback: z.string() })
  .strict()
  .meta({ id: "CallbackRef" });

export type HandleRef = z.infer<typeof handleRef>;
export type CallbackRef = z.infer<typeof callbackRef>;

/** A method's result when it creates an object the client keeps. */
export const handleResult = z.object({ handle: z.string() }).strict();

// ---------------------------------------------------------------------------
// Type-level drift guards. Each protocol module asserts that its schemas
// cover the TypeScript type they mirror, so adding a field to an exposed SDK
// type fails `tsc` until the protocol (and so the Python SDK) handles it.
// ---------------------------------------------------------------------------

/** Exact type equality. */
export type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;

/** Compile-time assertion; `Expect<false>` is a type error. */
export type Expect<T extends true> = T;

/**
 * The schema's keys are exactly the TS type's keys, minus the keys the
 * protocol deliberately leaves out. A new optional field on the TS type
 * breaks this too, which mutual assignability alone would miss.
 */
export type KeysCovered<Schema, Ts, Omitted extends PropertyKey> = Equal<
  keyof Schema,
  Exclude<keyof Ts, Omitted>
>;

/**
 * What the schema parses can be handed to the engine as is, except for the
 * fields the handler converts first (handles, callbacks, narrowed shapes).
 */
export type PassesThrough<
  Schema,
  Ts,
  Converted extends keyof Schema = never,
> = [Omit<Schema, Converted>] extends [
  Pick<Ts, Exclude<keyof Schema, Converted> & keyof Ts>,
]
  ? true
  : false;

/**
 * Keys typed `never` (optional discriminators like `url?: never` on a stdio
 * config). They can't carry a value, so no schema lists them.
 */
export type NeverKeys<T> = {
  [K in keyof T]-?: [Exclude<T[K], undefined>] extends [never] ? K : never;
}[keyof T];
