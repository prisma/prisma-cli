/**
 * The published JSON Schemas: what real runs print validates against
 * them, sets a reader must expect to grow are open, and the emitted
 * schemas are pinned in files beside this test.
 */
import {
  defineCommand,
  defineSessionCommand,
  type JsonOutput,
} from "@prisma/cli-engine";
import { CliStructuredError, notOk, ok } from "@prisma/cli-engine/protocol";
import {
  commandListSchema,
  commandListType,
  diagnosticSchema,
  diagnosticType,
  envelopeSchema,
  envelopeType,
  streamEventSchema,
  streamEventType,
} from "@prisma/cli-engine/schemas";
import { createTestCli } from "@prisma/cli-engine/testing";
import { type } from "arktype";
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

function assertValid(validator: type.Any, value: unknown): void {
  const out = validator(value);
  if (out instanceof type.errors) {
    throw new Error(`${out.summary}\n${JSON.stringify(value, null, 2)}`);
  }
}

describe("real output validates", () => {
  test("a completed envelope", async () => {
    const result = await cli().run(["done", "--json"]);

    assertValid(envelopeType, result.envelope);
  });

  test("an errored envelope, and its diagnostic", async () => {
    const result = await cli().run(["fails", "--json"]);

    assertValid(envelopeType, result.envelope);
    if (result.envelope?.ok !== false) {
      throw new Error("expected an errored envelope");
    }
    assertValid(diagnosticType, result.envelope.error);
  });

  test("every line of a stream", async () => {
    const result = await cli().run(["watch", "--json"]);

    expect(result.json.length).toBeGreaterThan(9);
    for (const line of result.json) {
      assertValid(streamEventType, line);
    }
  });

  test("the command list", async () => {
    const result = await cli().run(["--help", "--json"]);

    assertValid(envelopeType, result.envelope);
    if (result.envelope?.ok !== true) {
      throw new Error("expected a completed envelope");
    }
    assertValid(commandListType, result.envelope.result);
  });
});

describe("the schemas reject what is wrong", () => {
  test("an envelope without formatVersion", () => {
    expect(
      envelopeType({
        ok: true,
        commandId: "x",
        exitCode: 0,
        result: {},
        diagnostics: [],
        nextActions: [],
      }),
    ).toBeInstanceOf(type.errors);
  });

  test("a result that is not an object", () => {
    expect(
      envelopeType({
        formatVersion: 1,
        ok: true,
        commandId: "x",
        exitCode: 0,
        result: null,
        diagnostics: [],
        nextActions: [],
      }),
    ).toBeInstanceOf(type.errors);
  });

  test("a diagnostic code with no dot", () => {
    expect(
      diagnosticType({
        code: "BROKEN",
        severity: "error",
        summary: "x",
        nextActions: [],
      }),
    ).toBeInstanceOf(type.errors);
  });

  test("a known event missing its own fields", () => {
    expect(
      streamEventType({ kind: "message", commandId: "x", timestamp: "t" }),
    ).toBeInstanceOf(type.errors);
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
    assertValid(streamEventType, line as JsonOutput);
  });

  test("a next action of a kind this version does not know", () => {
    assertValid(diagnosticType, {
      code: "A.B",
      severity: "warn",
      summary: "x",
      nextActions: [{ kind: "a-later-kind", label: "y" }],
    });
  });

  test("a field this version does not know", () => {
    assertValid(envelopeType, {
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
