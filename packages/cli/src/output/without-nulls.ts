/**
 * ADR 0008 rule 5: a result leaves an absent value out; it never writes
 * `null`. Commands whose working types carry `null` for "not known"
 * pass their result through this at the JSON boundary.
 */

type NullableKeys<T> = {
  [K in keyof T]-?: null extends T[K] ? K : never;
}[keyof T];

/** `T` with every field that may be `null` made optional instead, at
 *  any depth. */
export type WithoutNulls<T> = T extends readonly (infer U)[]
  ? WithoutNulls<U>[]
  : T extends object
    ? {
        [K in Exclude<keyof T, NullableKeys<T>>]: WithoutNulls<T[K]>;
      } & {
        [K in NullableKeys<T>]?: WithoutNulls<Exclude<T[K], null>>;
      }
    : T;

export function withoutNulls<T>(value: T): WithoutNulls<T> {
  return strip(value) as WithoutNulls<T>;
}

function strip(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => (item === null ? null : strip(item)));
  }
  if (!isPlainObject(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, field]) => field !== null)
      .map(([key, field]) => [key, strip(field)]),
  );
}

/** Only arrays and plain objects are walked: a `Date`, `URL` or class
 *  instance is left for `JSON.stringify` to write as it always has. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
