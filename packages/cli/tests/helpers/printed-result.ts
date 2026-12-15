/**
 * The `result` a command printed under `--json`, as a script reads it,
 * checked against ADR 0008 rule 5: no field anywhere is `null`. An
 * absent value is left out instead.
 *
 * `auth whoami`, `project show` and `auth workspace use`'s
 * `workspace.name` still write `null` until create-prisma reads an
 * absent field; their tests name the paths in `allowNull`.
 */
import { expect } from "vitest";

/** Parsed JSON, read field by field in assertions. */
// biome-ignore lint/suspicious/noExplicitAny: tests read printed JSON field by field
export type PrintedJson = Record<string, any>;

export function printedResult(
  stdout: string,
  options: { readonly allowNull?: readonly string[] } = {},
): PrintedJson {
  const lines = stdout.trim().split("\n");
  // One envelope, or a stream whose last line is the `result` event.
  const last = JSON.parse(lines.at(-1) ?? "") as {
    ok?: boolean;
    result?: PrintedJson;
    envelope?: { ok: boolean; result?: PrintedJson };
  };
  const envelope = last.envelope ?? last;
  expect(envelope.ok, "expected a completed envelope").toBe(true);
  const result = envelope.result ?? {};
  expect(nullPaths(result, "result")).toEqual(
    (options.allowNull ?? []).filter((path) =>
      nullPaths(result, "result").includes(path),
    ),
  );
  return result;
}

/** Every path in `value` whose value is `null`: `result.items[0].region`. */
export function nullPaths(value: unknown, path: string): string[] {
  if (value === null) return [path];
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => nullPaths(item, `${path}[${index}]`));
  }
  if (typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(
      ([key, field]) => nullPaths(field, `${path}.${key}`),
    );
  }
  return [];
}
