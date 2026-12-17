/**
 * The published JSON Schemas: the files the package exports are the
 * documents the ./schemas subpath exports, what real runs print
 * validates against them under a draft 2020-12 validator, sets a reader
 * must expect to grow are open, and the documents are pinned in files
 * beside this test.
 */
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { defineCommand, defineSessionCommand } from "@prisma/cli-engine";
import { CliStructuredError, notOk, ok } from "@prisma/cli-engine/protocol";
import * as schemas from "@prisma/cli-engine/schemas";
import {
  commandListSchema,
  diagnosticSchema,
  envelopeSchema,
  streamEventSchema,
} from "@prisma/cli-engine/schemas";
import { createTestCli } from "@prisma/cli-engine/testing";
import Ajv2020 from "ajv/dist/2020";
import { describe, expect, test } from "vitest";

const present = {
  human: () => [],
  stdout: () => [],
  json: () => ({ name: "x" }),
  next: () => [{ kind: "done" as const, label: "Nothing else" }],
};

function cli() {
  return createTestCli({
    commands: {
      done: defineCommand({
        help: { summary: "Completes" },
        handler: async (_args, ctx) =>
          ok(
            ctx.present(
              {
                data: {},
                exitCode: 0,
                diagnostics: [
                  {
                    code: "DEMO.NOTE",
                    severity: "info",
                    summary: "A note",
                    where: { path: "a.ts", line: 3 },
                    nextActions: [
                      { kind: "open-url", label: "Read", url: "https://x" },
                    ],
                  },
                ],
              },
              present,
            ),
          ),
      }),
      fails: defineCommand({
        help: { summary: "Fails" },
        handler: async () =>
          notOk(
            new CliStructuredError("DEMO.BROKEN", "It broke", {
              why: "Always",
              meta: { attempt: 1 },
            }),
          ),
      }),
      watch: defineSessionCommand({
        help: { summary: "Streams the vocabulary" },
        handler: async (_args, ctx) => {
          ctx.report({ kind: "step-started", step: "a", id: "1" });
          ctx.report({ kind: "step-finished", step: "a", outcome: "ok" });
          ctx.report({ kind: "progress", completed: 1, total: 2 });
          ctx.report({ kind: "message", severity: "info", text: "hi" });
          ctx.report({
            kind: "output",
            source: "x",
            channel: "data",
            line: "l",
          });
          ctx.report({
            kind: "remediation",
            action: { kind: "run-command", label: "Retry", command: "x" },
          });
          ctx.report({ kind: "endpoint", name: "app", url: "https://x" });
          ctx.report({ kind: "status", subject: "s", status: "up" });
          ctx.report({ kind: "artifact", path: "out.json" });
          return ok(undefined);
        },
      }),
    },
  });
}

const IMPORT_STATEMENT = /^\s*import\b/m;

const SCHEMA_FILES = {
  envelope: "envelope.schema.json",
  streamEvent: "stream-event.schema.json",
  diagnostic: "diagnostic.schema.json",
  commandList: "command-list.schema.json",
} as const;

async function schemaFile(name: keyof typeof SCHEMA_FILES): Promise<object> {
  const file = createRequire(import.meta.url).resolve(
    `@prisma/cli-engine/schemas/${SCHEMA_FILES[name]}`,
  );
  return JSON.parse(await readFile(file, "utf8")) as object;
}

const ajv = new Ajv2020({ strict: false, allErrors: true });
const validators = {
  envelope: ajv.compile(await schemaFile("envelope")),
  streamEvent: ajv.compile(await schemaFile("streamEvent")),
  diagnostic: ajv.compile(await schemaFile("diagnostic")),
  commandList: ajv.compile(await schemaFile("commandList")),
};

function valid(name: keyof typeof validators, value: unknown): boolean {
  return validators[name](value);
}

function assertValid(name: keyof typeof validators, value: unknown): void {
  const validate = validators[name];
  if (!validate(value)) {
    throw new Error(
      `${ajv.errorsText(validate.errors)}\n${JSON.stringify(value, null, 2)}`,
    );
  }
}

describe("real output validates", () => {
  test("a completed envelope", async () => {
    const result = await cli().run(["done", "--json"]);

    assertValid("envelope", result.envelope);
  });

  test("an errored envelope, and its diagnostic", async () => {
    const result = await cli().run(["fails", "--json"]);

    assertValid("envelope", result.envelope);
    if (result.envelope?.ok !== false) {
      throw new Error("expected an errored envelope");
    }
    assertValid("diagnostic", result.envelope.error);
  });

  test("every line of a stream", async () => {
    const result = await cli().run(["watch", "--json"]);

    expect(result.json.length).toBeGreaterThan(9);
    for (const line of result.json) {
      assertValid("streamEvent", line);
    }
  });

  test("the command list", async () => {
    const result = await cli().run(["--help", "--json"]);

    assertValid("envelope", result.envelope);
    if (result.envelope?.ok !== true) {
      throw new Error("expected a completed envelope");
    }
    assertValid("commandList", result.envelope.result);
  });
});

describe("the schemas reject what is wrong", () => {
  test("an envelope without formatVersion", () => {
    expect(
      valid("envelope", {
        ok: true,
        commandId: "x",
        exitCode: 0,
        result: {},
        diagnostics: [],
        nextActions: [],
      }),
    ).toBe(false);
  });

  test("a result that is not an object", () => {
    expect(
      valid("envelope", {
        formatVersion: 1,
        ok: true,
        commandId: "x",
        exitCode: 0,
        result: null,
        diagnostics: [],
        nextActions: [],
      }),
    ).toBe(false);
  });

  test("a diagnostic code with no dot", () => {
    expect(
      valid("diagnostic", {
        code: "BROKEN",
        severity: "error",
        summary: "x",
        nextActions: [],
      }),
    ).toBe(false);
  });

  test("a known event missing its own fields", () => {
    expect(
      valid("streamEvent", { kind: "message", commandId: "x", timestamp: "t" }),
    ).toBe(false);
  });
});

describe("open sets", () => {
  test("an event of a kind this version does not know", () => {
    const line: unknown = {
      kind: "a-kind-from-a-later-release",
      commandId: "x",
      timestamp: "t",
      anything: 1,
    };
    assertValid("streamEvent", line);
  });

  test("a next action of a kind this version does not know", () => {
    assertValid("diagnostic", {
      code: "A.B",
      severity: "warn",
      summary: "x",
      nextActions: [{ kind: "a-later-kind", label: "y" }],
    });
  });

  test("a command kind, flag type or positional type this version does not know", () => {
    assertValid("commandList", {
      sharedFlags: [],
      groups: [],
      commands: [
        {
          commandPath: "x",
          commandId: "x",
          kind: "a-later-kind",
          summary: "x",
          maturity: "ga",
          streams: false,
          runsUntilStopped: false,
          maySpawn: false,
          printsDocument: false,
          takesSharedFlags: true,
          promisedEvents: [],
          flags: [
            {
              name: "--x",
              type: "a-later-type",
              brief: "x",
              optional: true,
              repeated: false,
              negatable: false,
              maturity: "ga",
              printsDocument: false,
            },
          ],
          positionals: [
            {
              name: "x",
              type: "a-later-type",
              optional: false,
              variadic: false,
            },
          ],
          exitCodes: [],
        },
      ],
    });
  });

  test("a field this version does not know", () => {
    assertValid("envelope", {
      formatVersion: 1,
      ok: true,
      commandId: "x",
      exitCode: 0,
      result: {},
      diagnostics: [],
      nextActions: [],
      addedLater: true,
    });
  });
});

describe("the published schemas", () => {
  test("the subpath's module is data: it imports nothing", async () => {
    const manifest = createRequire(import.meta.url)(
      "@prisma/cli-engine/package.json",
    ) as { exports: Record<string, { import?: string }> };
    const entry = manifest.exports["./schemas"]?.import ?? "";
    const source = await readFile(
      new URL(`../${entry}`, import.meta.url),
      "utf8",
    );

    expect(source).not.toMatch(IMPORT_STATEMENT);
    expect(source).not.toContain("arktype");
  });

  test("the subpath exports the four documents and nothing else", () => {
    expect(Object.keys(schemas).sort()).toEqual([
      "commandListSchema",
      "diagnosticSchema",
      "envelopeSchema",
      "streamEventSchema",
    ]);
  });

  test.each([
    ["envelope", envelopeSchema],
    ["streamEvent", streamEventSchema],
    ["diagnostic", diagnosticSchema],
    ["commandList", commandListSchema],
  ] as const)("the %s file is the exported document", async (name, schema) => {
    expect(await schemaFile(name)).toEqual(schema);
  });
});

describe("the emitted JSON Schemas", () => {
  test.each([
    ["envelope", envelopeSchema],
    ["stream-event", streamEventSchema],
    ["diagnostic", diagnosticSchema],
    ["command-list", commandListSchema],
  ])("%s is pinned", async (name, schema) => {
    expect(schema).toMatchObject({
      $schema: "https://json-schema.org/draft/2020-12/schema",
    });
    await expect(`${JSON.stringify(schema, null, 2)}\n`).toMatchFileSnapshot(
      // Not .json: the repository's formatter would rewrite the file.
      `./__snapshots__/schemas/${name}.schema.json.snap`,
    );
  });
});
