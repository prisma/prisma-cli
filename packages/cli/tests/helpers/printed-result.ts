/**
 * The `result` a command printed under `--json`, as a script reads it,
 * checked against ADR 0008 rule 5: no field anywhere is `null`. An
 * absent value is left out instead.
 *
 * It is also checked against a closed copy of the command's JSON Schema,
 * when the command has one: the command prints its named type, and no
 * field the type does not declare.
 *
 * `auth whoami`, `project show` and `auth workspace use`'s
 * `workspace.name` still write `null` until create-prisma reads an
 * absent field; their tests name the paths in `allowNull`.
 */
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import { expect, TestRunner } from "vitest";
import {
  closedSchema,
  generateResultSchemas,
} from "../../scripts/result-schemas-lib";
import {
  RESULT_TYPES,
  type ResultCommandPath,
  schemaFileFor,
} from "../../src/result-schemas";
import type { CheckedResultsMeta } from "./printed-result-coverage";

const ajv = new Ajv2020({ strict: false, allErrors: true });
let validators: Map<ResultCommandPath, ValidateFunction> | undefined;

/** A closed copy of each command's schema, generated from the current
 *  types once per test worker, so a single test file checks against the
 *  code as it is, and a field the type does not declare fails. */
function validatorFor(command: ResultCommandPath): ValidateFunction {
  validators ??= new Map(
    [...generateResultSchemas()].map(([path, schema]) => [
      path,
      ajv.compile(closedSchema(schema) as Record<string, unknown>),
    ]),
  );
  const validate = validators.get(command);
  if (validate === undefined) {
    throw new Error(`no schema was generated for "${command}"`);
  }
  return validate;
}

/** Where `result` breaks the command's closed schema; none for a
 *  command that publishes no schema. */
function schemaErrors(
  command: string | undefined,
  result: unknown,
): readonly unknown[] {
  if (command === undefined || !(command in RESULT_TYPES)) return [];
  const validate = validatorFor(command as ResultCommandPath);
  if (!validate(result)) return validate.errors ?? [];
  recordChecked(command);
  return [];
}

/** Records on the running test that this command's printed result was
 *  validated; printed-result-coverage.ts reads it after the run. */
function recordChecked(command: string): void {
  const test = TestRunner.getCurrentTest();
  if (test === undefined) return;
  const meta = test.meta as CheckedResultsMeta;
  meta.checkedResults = [...(meta.checkedResults ?? []), command];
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
    `the result is not exactly its type, per ${command === undefined ? "" : schemaFileFor(command as ResultCommandPath)}`,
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
