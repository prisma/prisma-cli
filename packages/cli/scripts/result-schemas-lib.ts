/**
 * Generates each command's `--json` result schema from its named type
 * (src/result-types.ts) with ts-json-schema-generator, which reads
 * TypeScript types as the compiler sees them, follows imports and
 * aliases, and carries each field's doc comment into its description.
 *
 * Its options keep the output to the keywords the compatibility check
 * compares (@repo/cli-conformance/cli-compat): every type is inlined
 * (`expose: "none"`, no `$ref`), because the generator points references
 * at draft-07's `definitions`, which draft 2020-12 calls `$defs`, objects accept fields a later release
 * adds (no `additionalProperties: false`), and each doc comment becomes
 * a description. The generator labels its output draft-07; the keywords it uses
 * here mean the same in draft 2020-12, which ADR 0008 names, so the label
 * is replaced.
 */
import { fileURLToPath } from "node:url";
import { COMPARED_KEYWORDS } from "@repo/cli-conformance/cli-compat";
import { createGenerator } from "ts-json-schema-generator";

export { COMPARED_KEYWORDS };

import { RESULT_TYPES, type ResultCommandPath } from "../src/result-schemas";

const CLI_DIR = fileURLToPath(new URL("..", import.meta.url));

export const DRAFT_2020_12 = "https://json-schema.org/draft/2020-12/schema";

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

/** Why a generated schema cannot be published: a keyword the
 *  compatibility check does not compare, or a tuple's array-valued
 *  `items`, which is draft-07's form and invalid in draft 2020-12. */
export function schemaProblems(schema: unknown): string[] {
  const unknown = [...schemaKeywords(schema)].filter(
    (keyword) => !COMPARED_KEYWORDS.has(keyword),
  );
  return [
    ...unknown.map(
      (keyword) =>
        `it uses ${keyword}, which the compatibility check does not compare`,
    ),
    ...(hasArrayItems(schema)
      ? [
          "it has an array-valued items (a tuple), which draft 2020-12 writes as prefixItems",
        ]
      : []),
  ];
}

function hasArrayItems(node: unknown): boolean {
  if (Array.isArray(node)) return node.some(hasArrayItems);
  if (typeof node !== "object" || node === null) return false;
  return Object.entries(node).some(([keyword, value]) =>
    keyword === "items" && Array.isArray(value) ? true : hasArrayItems(value),
  );
}

/**
 * A copy of a schema that refuses any field it does not declare: every
 * object with `properties` and no `additionalProperties` of its own gets
 * `additionalProperties: false`. For tests only: it shows a command prints
 * exactly its type. The published schema stays open, so readers survive a
 * field a later release adds.
 */
export function closedSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(closedSchema);
  if (typeof schema !== "object" || schema === null) return schema;
  const node = schema as Record<string, unknown>;
  const closed: Record<string, unknown> = {};
  for (const [keyword, value] of Object.entries(node)) {
    closed[keyword] =
      keyword === "properties"
        ? Object.fromEntries(
            Object.entries(value as Record<string, unknown>).map(
              ([name, property]) => [name, closedSchema(property)],
            ),
          )
        : closedSchema(value);
  }
  if ("properties" in node && !("additionalProperties" in node)) {
    closed.additionalProperties = false;
  }
  return closed;
}

const CODE_SPAN = /`([^`]+)`/g;
const NAME = /[A-Za-z][A-Za-z0-9]*/g;
const FIELDS_IN_BRACES = /\{([^}]*)\}/g;

/**
 * The result names docs/reference/output-names.md lists: the first column
 * of the tables under "Command results" (up to Composer's section), and
 * the fields a row spells out in braces, such as
 * `repository{owner, name, fullName, url}`.
 */
export function listedResultNames(document: string): Set<string> {
  const start = document.indexOf("## Command results");
  const end = document.indexOf("### Composer's results", start);
  const section = document.slice(start, end === -1 ? undefined : end);
  const names = new Set<string>();
  for (const row of section.split("\n")) {
    if (!row.startsWith("| `")) continue;
    const [first = ""] = row.slice(1).split(" | ");
    for (const span of first.matchAll(CODE_SPAN)) {
      for (const word of (span[1] ?? "").matchAll(NAME)) names.add(word[0]);
    }
    for (const span of row.matchAll(CODE_SPAN)) {
      for (const braces of (span[1] ?? "").matchAll(FIELDS_IN_BRACES)) {
        for (const word of (braces[1] ?? "").matchAll(NAME)) {
          names.add(word[0]);
        }
      }
    }
  }
  return names;
}
