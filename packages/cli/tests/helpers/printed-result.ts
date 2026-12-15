/**
 * The `result` a command printed under `--json`, as a script reads it,
 * checked against ADR 0008 rule 5: no field anywhere is `null`. An
 * absent value is left out instead.
 *
 * It is also checked against the command's published JSON Schema, when
 * the command has one: what the code prints is what the schema says.
 *
 * `auth whoami`, `project show` and `auth workspace use`'s
 * `workspace.name` still write `null` until create-prisma reads an
 * absent field; their tests name the paths in `allowNull`.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import { expect } from "vitest";
import {
  RESULT_TYPES,
  type ResultCommandPath,
  schemaFileFor,
} from "../../src/result-schemas";

const DIST = path.resolve(import.meta.dirname, "../../dist");
const ajv = new Ajv2020({ strict: false, allErrors: true });
const validators = new Map<ResultCommandPath, ValidateFunction>();

/** Where `result` breaks the command's published schema; none for a
 *  command that publishes no schema. */
function schemaErrors(
  command: string | undefined,
  result: unknown,
): readonly unknown[] {
  if (command === undefined || !(command in RESULT_TYPES)) return [];
  const validate = validatorFor(command as ResultCommandPath);
  return validate(result) ? [] : (validate.errors ?? []);
}

/** The validator for a command's published schema, built from dist: the
 *  package's test script builds first. */
function validatorFor(command: ResultCommandPath): ValidateFunction {
  const cached = validators.get(command);
  if (cached !== undefined) return cached;
  const file = path.join(DIST, schemaFileFor(command));
  if (!existsSync(file)) {
    throw new Error(
      `${schemaFileFor(command)} is not built: run \`pnpm --filter @prisma/cli build\` first`,
    );
  }
  const validate = ajv.compile(JSON.parse(readFileSync(file, "utf8")));
  validators.set(command, validate);
  return validate;
}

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
    commandId?: string;
    result?: PrintedJson;
    envelope?: { ok: boolean; commandId?: string; result?: PrintedJson };
  };
  const envelope = last.envelope ?? last;
  expect(envelope.ok, "expected a completed envelope").toBe(true);
  const result = envelope.result ?? {};
  const command = envelope.commandId?.replaceAll(".", " ");
  expect(
    schemaErrors(command, result),
    `the result does not match its published schema, ${command === undefined ? "" : schemaFileFor(command as ResultCommandPath)}`,
  ).toEqual([]);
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
