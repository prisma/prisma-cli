/**
 * The JSON Schemas generated from each command's `--json` result type
 * (scripts/result-schemas-lib.ts), checked for what the compatibility
 * check and readers rely on.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import Ajv2020 from "ajv/dist/2020";
import { beforeAll, describe, expect, it } from "vitest";
import {
  COMPARED_KEYWORDS,
  closedSchema,
  generateResultSchemas,
  listedResultNames,
  schemaKeywords,
  schemaProblems,
} from "../scripts/result-schemas-lib";
import { mountedCommands } from "../src/cli";
import {
  outputSchemaFor,
  RESULT_TYPES,
  type ResultCommandPath,
  schemaFileFor,
} from "../src/result-schemas";
import { coverageProblems } from "./helpers/printed-result-coverage";

type Schema = Record<string, unknown>;

const NOT_PROMISED = /Not promised/;
const DIST_CLI = path.resolve(import.meta.dirname, "../dist/cli");
const PACKAGES = path.resolve(import.meta.dirname, "../..");
const BUILDS = [
  {
    name: "@prisma/cli",
    packageDir: path.join(PACKAGES, "cli"),
    bin: path.join(PACKAGES, "cli/dist/cli.js"),
  },
  {
    name: "prisma",
    packageDir: path.join(PACKAGES, "prisma"),
    bin: path.join(PACKAGES, "prisma/dist/prisma.js"),
  },
];

function commandListOf(
  bin: string,
): { commandPath: string; outputSchema?: string }[] {
  const stdout = execFileSync(process.execPath, [bin, "--help", "--json"], {
    cwd: path.dirname(bin),
    encoding: "utf8",
  });
  const lines = stdout.trim().split("\n");
  return JSON.parse(lines.at(-1) ?? "").result.commands;
}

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

  it("are valid draft 2020-12 schemas", () => {
    const ajv = new Ajv2020({ strict: false });
    for (const [command, schema] of schemas) {
      expect(ajv.validateSchema(schema), command).toBe(true);
    }
  });

  it("refuse a keyword the check does not compare, and a tuple's array-valued items", () => {
    expect(schemaProblems({ type: "object", not: {} })).toEqual([
      "it uses not, which the compatibility check does not compare",
    ]);
    expect(
      schemaProblems({ type: "array", items: [{ type: "string" }] }),
    ).toEqual([
      "it has an array-valued items (a tuple), which draft 2020-12 writes as prefixItems",
    ]);
    for (const [command, schema] of schemas) {
      expect(schemaProblems(schema), command).toEqual([]);
    }
  });

  it("use only keywords the compatibility check compares", () => {
    for (const [command, schema] of schemas) {
      const unknown = [...schemaKeywords(schema)].filter(
        (keyword) => !COMPARED_KEYWORDS.has(keyword),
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
    const state = propertyAt(schemas.get("build list"), "items", "[]", "state");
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
      expect(field.description).toMatch(NOT_PROMISED);
    }
  });

  // The package's test script builds first, so in CI this compares the
  // files the build wrote with what the types generate now.
  it.skipIf(!existsSync(DIST_CLI))(
    "are what the build wrote into dist/cli",
    async () => {
      for (const [command, schema] of schemas) {
        const built = JSON.parse(
          readFileSync(
            path.join(DIST_CLI, "..", schemaFileFor(command)),
            "utf8",
          ),
        );
        expect(built, command).toEqual(schema);
      }
    },
  );

  // Each package's build names itself, so a user who installed only one of
  // them can resolve every outputSchema its --help --json lists.
  for (const build of BUILDS) {
    it.skipIf(!existsSync(build.bin))(
      `are named from ${build.name} in its own build`,
      () => {
        const listed = commandListOf(build.bin).filter(
          (command) => command.outputSchema !== undefined,
        );
        const own = listed.filter(({ commandPath }) =>
          Object.hasOwn(RESULT_TYPES, commandPath),
        );
        expect(own.length).toBe(Object.keys(RESULT_TYPES).length);
        const resolveFrom = createRequire(
          path.join(build.packageDir, "package.json"),
        );
        for (const { commandPath, outputSchema = "" } of own) {
          expect(outputSchema, commandPath).toMatch(
            new RegExp(`^${build.name}/cli/`),
          );
        }
        for (const { commandPath, outputSchema = "" } of listed) {
          expect(
            () => resolveFrom.resolve(outputSchema),
            commandPath,
          ).not.toThrow();
        }
      },
    );
  }

  it("name each command's schema file in its outputSchema", () => {
    for (const command of Object.keys(RESULT_TYPES) as ResultCommandPath[]) {
      const mounted = mountedCommands[command] as { outputSchema?: string };
      expect(mounted.outputSchema, command).toBe(outputSchemaFor(command));
    }
  });

  it("use only field names docs/reference/output-names.md lists", async () => {
    const listed = listedResultNames(await readOutputNames());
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

describe("printedResult coverage", () => {
  it("names each result command no test validated", () => {
    const checked = new Set(
      Object.keys(RESULT_TYPES).filter((command) => command !== "feedback"),
    );
    expect(coverageProblems(checked)).toEqual([
      'no test validates the printed result of "feedback"',
    ]);
    expect(coverageProblems(new Set(Object.keys(RESULT_TYPES)))).toEqual([]);
  });
});

describe("listedResultNames", () => {
  it("reads the first column of the Command results tables, and the fields a row spells out", async () => {
    const listed = listedResultNames(await readOutputNames());
    expect(listed.has("link")).toBe(true);
    expect(listed.has("fullName")).toBe(true);
    // Names from elsewhere in the document are not result names.
    for (const name of ["ok", "error", "result", "envelope", "data"]) {
      expect(listed.has(name), name).toBe(false);
    }
  });
});

describe("the helper's closed copy of a schema", () => {
  it("refuses a field the type does not declare, and keeps maps open", () => {
    const closed = closedSchema({
      type: "object",
      properties: {
        item: { type: "object", properties: { id: { type: "string" } } },
        map: { type: "object", additionalProperties: { type: "string" } },
      },
    });
    const validate = new Ajv2020({ strict: false }).compile(
      closed as Record<string, unknown>,
    );
    expect(validate({ item: { id: "a" }, map: { any: "b" } })).toBe(true);
    expect(validate({ item: { id: "a", extra: 1 } })).toBe(false);
    expect(validate({ item: { id: "a" }, extra: 1 })).toBe(false);
  });
});

function readOutputNames(): Promise<string> {
  return readFile(
    path.resolve(
      import.meta.dirname,
      "../../../docs/reference/output-names.md",
    ),
    "utf8",
  );
}

/** Every property name a schema declares, at any depth. */
function propertyNames(
  schema: unknown,
  found = new Set<string>(),
): Set<string> {
  if (Array.isArray(schema)) {
    for (const item of schema) propertyNames(item, found);
    return found;
  }
  if (typeof schema !== "object" || schema === null) return found;
  for (const [key, child] of Object.entries(schema)) {
    if (key === "properties") {
      for (const [name, property] of Object.entries(child as Schema)) {
        found.add(name);
        propertyNames(property, found);
      }
    } else {
      propertyNames(child, found);
    }
  }
  return found;
}
