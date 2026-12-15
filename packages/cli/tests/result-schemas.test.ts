/**
 * The JSON Schemas generated from each command's `--json` result type
 * (scripts/result-schemas-lib.ts), checked for what the compatibility
 * check and readers rely on.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  generateResultSchemas,
  schemaKeywords,
  UNDERSTOOD_KEYWORDS,
} from "../scripts/result-schemas-lib";
import { mountedCommands } from "../src/cli";
import {
  outputSchemaFor,
  RESULT_TYPES,
  type ResultCommandPath,
} from "../src/result-schemas";

type Schema = Record<string, unknown>;

let schemas: Map<ResultCommandPath, Schema>;

beforeAll(() => {
  schemas = generateResultSchemas();
}, 120_000);

function propertyAt(schema: unknown, ...names: string[]): Schema {
  let node = schema as Schema;
  for (const name of names) {
    if (name === "[]") {
      node = node.items as Schema;
      continue;
    }
    node = (node.properties as Record<string, Schema>)[name] as Schema;
  }
  return node;
}

describe("the generated result schemas", () => {
  it("cover every command in the registry, as draft 2020-12", () => {
    expect([...schemas.keys()].sort()).toEqual(
      Object.keys(RESULT_TYPES).sort(),
    );
    for (const schema of schemas.values()) {
      expect(schema.$schema).toBe(
        "https://json-schema.org/draft/2020-12/schema",
      );
      expect(schema.type).toBe("object");
    }
  });

  it("use only keywords the compatibility check compares", () => {
    for (const [command, schema] of schemas) {
      const unknown = [...schemaKeywords(schema)].filter(
        (keyword) => !UNDERSTOOD_KEYWORDS.has(keyword),
      );
      expect(unknown, command).toEqual([]);
    }
  });

  it("allow fields a later release adds", () => {
    for (const [command, schema] of schemas) {
      expect(JSON.stringify(schema), command).not.toContain(
        '"additionalProperties":false',
      );
    }
  });

  it("keep sets the Management API owns as plain strings", () => {
    const state = propertyAt(
      schemas.get("build list"),
      "items",
      "[]",
      "state",
    );
    expect(state).toMatchObject({ type: "string" });
    expect(state).not.toHaveProperty("enum");
    const status = propertyAt(
      schemas.get("postgres list"),
      "items",
      "[]",
      "status",
    );
    expect(status).not.toHaveProperty("enum");
  });

  it("mark platform text for people as not promised", () => {
    const fields = [
      propertyAt(schemas.get("build list"), "items", "[]", "errorMessage"),
      propertyAt(schemas.get("service domain show"), "domain", "failureReason"),
      propertyAt(schemas.get("service domain show"), "domain", "dnsDetail"),
      propertyAt(
        schemas.get("service domain show"),
        "domain",
        "heldBy",
        "message",
      ),
    ];
    for (const field of fields) {
      expect(field.description).toMatch(/Not promised/);
    }
  });

  it("name each command's schema file in its outputSchema", () => {
    for (const command of Object.keys(RESULT_TYPES) as ResultCommandPath[]) {
      const mounted = mountedCommands[command] as { outputSchema?: string };
      expect(mounted.outputSchema, command).toBe(outputSchemaFor(command));
    }
  });

  it("use only field names docs/reference/output-names.md lists", async () => {
    const names = await readFile(
      path.resolve(import.meta.dirname, "../../../docs/reference/output-names.md"),
      "utf8",
    );
    const listed = new Set(
      [...names.matchAll(/`([A-Za-z][A-Za-z0-9]*)`/g)].map((match) => match[1]),
    );
    const unlisted = new Map<string, string[]>();
    for (const [command, schema] of schemas) {
      for (const name of propertyNames(schema)) {
        if (!listed.has(name)) {
          unlisted.set(name, [...(unlisted.get(name) ?? []), command]);
        }
      }
    }
    expect(Object.fromEntries(unlisted)).toEqual({});
  });
});

/** Every property name a schema declares, at any depth. */
function propertyNames(schema: unknown): Set<string> {
  const found = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(visit);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    const properties = (node as Schema).properties;
    if (typeof properties === "object" && properties !== null) {
      for (const [name, child] of Object.entries(properties)) {
        found.add(name);
        visit(child);
      }
    }
    for (const [key, child] of Object.entries(node)) {
      if (key !== "properties") visit(child);
    }
  };
  visit(schema);
  return found;
}
