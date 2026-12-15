/**
 * Generates each command's `--json` result schema from its named type
 * (src/result-types.ts) with ts-json-schema-generator, which reads
 * TypeScript types as the compiler sees them, follows imports and
 * aliases, and carries each field's doc comment into its description.
 *
 * Its options keep the output to the keywords the compatibility check
 * compares (@repo/cli-conformance/cli-compat): every type is inlined
 * (`expose: "none"`, no `$ref`), objects accept fields a later release
 * adds (no `additionalProperties: false`), and each doc comment becomes
 * a description. The generator labels its output draft-07; the keywords it uses
 * here mean the same in draft 2020-12, which ADR 0008 names, so the label
 * is replaced.
 */
import { fileURLToPath } from "node:url";
import { createGenerator } from "ts-json-schema-generator";
import { RESULT_TYPES, type ResultCommandPath } from "../src/result-schemas";

const CLI_DIR = fileURLToPath(new URL("..", import.meta.url));

export const DRAFT_2020_12 = "https://json-schema.org/draft/2020-12/schema";

/** The keywords slice 2's schema comparison understands or ignores as
 *  annotations (packages/cli-conformance/src/checks/schema-compat.ts). */
export const UNDERSTOOD_KEYWORDS: ReadonlySet<string> = new Set([
  "type",
  "enum",
  "const",
  "properties",
  "required",
  "items",
  "anyOf",
  "oneOf",
  "$ref",
  "$defs",
  "additionalProperties",
  "pattern",
  "description",
  "title",
  "$schema",
  "$comment",
  "$id",
  "examples",
  "default",
]);

export function generateResultSchemas(): Map<
  ResultCommandPath,
  Record<string, unknown>
> {
  const generator = createGenerator({
    path: `${CLI_DIR}src/result-types.ts`,
    tsconfig: `${CLI_DIR}tsconfig.json`,
    expose: "none",
    topRef: false,
    jsDoc: "extended",
    additionalProperties: true,
    skipTypeCheck: true,
  });
  const schemas = new Map<ResultCommandPath, Record<string, unknown>>();
  for (const [command, type] of Object.entries(RESULT_TYPES) as [
    ResultCommandPath,
    string,
  ][]) {
    const { definitions, ...schema } = generator.createSchema(type) as Record<
      string,
      unknown
    >;
    // With every type inlined the generator still writes an empty
    // `definitions`, which says nothing; anything in it would be a `$ref`
    // target the compatibility check cannot follow.
    if (Object.keys(definitions ?? {}).length > 0) {
      throw new Error(`the schema of "${command}" has definitions`);
    }
    schemas.set(command, { ...schema, $schema: DRAFT_2020_12 });
  }
  return schemas;
}

/** Every keyword a schema uses, at any depth. Property names under
 *  `properties` are names, not keywords. */
export function schemaKeywords(schema: unknown): Set<string> {
  const found = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    for (const [keyword, value] of Object.entries(node)) {
      found.add(keyword);
      if (keyword === "properties" || keyword === "$defs") {
        Object.values(value as object).forEach(visit);
      } else if (keyword !== "enum" && keyword !== "const") {
        visit(value);
      }
    }
  };
  visit(schema);
  return found;
}
