/**
 * The compatibility check over hand-built command lists and schemas.
 * Each rule in ADR 0008's "What is compatible" has a case that breaks
 * it and, where the ADR allows the opposite change, a case that does not.
 */
import { describe, expect, test } from "vitest";
import {
  type BreakRecord,
  type CompatInput,
  type CompatSide,
  type CompatStatus,
  compareCli,
  compatExitCode,
  type JsonSchema,
  type ListedCommand,
  type ListedFlag,
  type Maturity,
  parseBreakRecord,
  renderCompat,
} from "../src/checks/cli-compat";

function flag(overrides: Partial<ListedFlag> = {}): ListedFlag {
  return {
    name: "--force",
    type: "boolean",
    brief: "Do it anyway",
    optional: true,
    repeated: false,
    negatable: false,
    maturity: "ga",
    ...overrides,
  };
}

function command(overrides: Partial<ListedCommand> = {}): ListedCommand {
  return {
    commandPath: "db verify",
    commandId: "db.verify",
    kind: "result",
    summary: "Check the database",
    maturity: "ga",
    streams: false,
    runsUntilStopped: false,
    maySpawn: false,
    printsDocument: false,
    takesSharedFlags: true,
    promisedEvents: [],
    flags: [],
    positionals: [],
    exitCodes: [],
    ...overrides,
  };
}

function side(
  commands: readonly ListedCommand[],
  extra: Partial<CompatSide> = {},
): CompatSide {
  return {
    commandList: { sharedFlags: [], groups: [], commands },
    engineSchemas: {},
    outputSchemas: {},
    ...extra,
  };
}

const NO_RECORD: BreakRecord = { lastRelease: "8.0.0", breaks: [] };

function compare(
  oldSide: CompatSide,
  newSide: CompatSide,
  record: BreakRecord = NO_RECORD,
) {
  const input: CompatInput = {
    old: oldSide,
    new: newSide,
    record,
    lastRelease: "8.0.0",
  };
  return compareCli(input);
}

/** The findings as `status kind at`, the shape most cases assert on. */
function summary(
  oldSide: CompatSide,
  newSide: CompatSide,
  record?: BreakRecord,
): string[] {
  return compare(oldSide, newSide, record).findings.map(
    (f) => `${f.status} ${f.kind}${f.at === undefined ? "" : ` ${f.at}`}`,
  );
}

function one(oldCommand: ListedCommand, newCommand: ListedCommand): string[] {
  return summary(side([oldCommand]), side([newCommand]));
}

describe("the command list", () => {
  test("an unchanged list reports nothing", () => {
    const list = side([command({ flags: [flag()] })]);
    expect(compare(list, list).findings).toEqual([]);
  });

  test("help text may change", () => {
    expect(
      one(
        command({ summary: "old", flags: [flag({ brief: "old" })] }),
        command({ summary: "new", flags: [flag({ brief: "new" })] }),
      ),
    ).toEqual([]);
  });

  test("a removed command breaks; a new command does not", () => {
    expect(
      summary(
        side([command()]),
        side([command({ commandPath: "db check", commandId: "db.check" })]),
      ),
    ).toEqual(["breaking command-removed", "compatible command-added"]);
  });

  test.each([
    ["kind", { kind: "session" }, "command-kind-changed"],
    ["streams", { streams: true }, "command-streams-changed"],
    [
      "runsUntilStopped",
      { runsUntilStopped: true },
      "command-runs-until-stopped-changed",
    ],
    [
      "printsDocument",
      { printsDocument: true },
      "command-prints-document-changed",
    ],
    ["commandId", { commandId: "db.check" }, "command-id-changed"],
    [
      "takesSharedFlags",
      { takesSharedFlags: false },
      "command-shared-flags-dropped",
    ],
  ] as const)("changing %s breaks", (_field, change, kind) => {
    expect(one(command(), command(change))).toEqual([`breaking ${kind}`]);
  });

  test("a kind removed from promisedEvents breaks; one added does not", () => {
    expect(
      one(
        command({ promisedEvents: ["endpoint"] }),
        command({ promisedEvents: ["status"] }),
      ),
    ).toEqual([
      "breaking promised-event-removed endpoint",
      "compatible promised-event-added status",
    ]);
  });

  test("a removed exit code breaks; a new one does not", () => {
    expect(
      one(
        command({ exitCodes: [{ code: 4, meaning: "drift" }] }),
        command({ exitCodes: [{ code: 5, meaning: "drift" }] }),
      ),
    ).toEqual(["breaking exit-code-removed 4", "compatible exit-code-added 5"]);
  });

  test("an exit code's meaning is help text", () => {
    expect(
      one(
        command({ exitCodes: [{ code: 4, meaning: "drift" }] }),
        command({ exitCodes: [{ code: 4, meaning: "the database drifted" }] }),
      ),
    ).toEqual([]);
  });

  test("lowering a GA command's level breaks; raising one does not", () => {
    expect(one(command(), command({ maturity: "preview" }))).toEqual([
      "breaking maturity-lowered",
    ]);
    expect(
      one(command({ maturity: "preview" }), command({ maturity: "ga" })),
    ).toEqual(["compatible maturity-raised"]);
  });

  test("outputSchema removed or renamed breaks; added does not", () => {
    const schema = "@prisma/x/cli/verify-output.schema.json";
    expect(one(command({ outputSchema: schema }), command())).toEqual([
      "breaking output-schema-removed",
    ]);
    expect(
      summary(
        side([command({ outputSchema: schema })], {
          outputSchemas: { [schema]: { type: "object" } },
        }),
        side([command({ outputSchema: "@prisma/x/cli/other.schema.json" })], {
          outputSchemas: {
            "@prisma/x/cli/other.schema.json": { type: "object" },
          },
        }),
      ),
    ).toEqual(["breaking output-schema-renamed"]);
    expect(one(command(), command({ outputSchema: schema }))).toEqual([
      "compatible output-schema-added",
    ]);
  });
});

describe("flags", () => {
  function flags(
    oldFlags: readonly ListedFlag[],
    newFlags: readonly ListedFlag[],
  ): string[] {
    return one(command({ flags: oldFlags }), command({ flags: newFlags }));
  }

  test("a removed flag breaks; a new optional flag does not", () => {
    expect(flags([flag()], [flag({ name: "--yes" })])).toEqual([
      "breaking flag-removed --force",
      "compatible flag-added --yes",
    ]);
  });

  test("a new required flag breaks", () => {
    expect(flags([], [flag({ optional: false })])).toEqual([
      "breaking flag-added-required --force",
    ]);
  });

  test("a flag made required breaks; one made optional does not", () => {
    expect(flags([flag()], [flag({ optional: false })])).toEqual([
      "breaking flag-made-required --force",
    ]);
    expect(flags([flag({ optional: false })], [flag()])).toEqual([
      "compatible flag-made-optional --force",
    ]);
  });

  test("a removed or changed alias breaks; a new alias does not", () => {
    expect(flags([flag({ alias: "-f" })], [flag()])).toEqual([
      "breaking flag-alias-removed --force",
    ]);
    expect(flags([flag({ alias: "-f" })], [flag({ alias: "-F" })])).toEqual([
      "breaking flag-alias-removed --force",
    ]);
    expect(flags([flag()], [flag({ alias: "-f" })])).toEqual([]);
  });

  test("a changed type breaks", () => {
    expect(flags([flag()], [flag({ type: "string" })])).toEqual([
      "breaking flag-type-changed --force",
    ]);
  });

  test("a changed default breaks when the flag was optional", () => {
    const f = flag({ type: "string", default: "a" });
    expect(flags([f], [{ ...f, default: "b" }])).toEqual([
      "breaking flag-default-changed --force",
    ]);
    expect(flags([flag({ type: "string" })], [f])).toEqual([
      "breaking flag-default-changed --force",
    ]);
  });

  test("a default given to a flag that was required does not break", () => {
    expect(
      flags(
        [flag({ type: "string", optional: false })],
        [flag({ type: "string", default: "a" })],
      ),
    ).toEqual(["compatible flag-made-optional --force"]);
  });

  test("a value removed from a flag's set breaks; one added does not", () => {
    const f = flag({ name: "--format", type: "enum", values: ["a", "b"] });
    expect(flags([f], [{ ...f, values: ["a", "c"] }])).toEqual([
      "breaking flag-value-removed --format",
      "compatible flag-value-added --format",
    ]);
  });

  test("a change of arity, repetition or negation breaks", () => {
    expect(
      flags(
        [flag({ type: "statement", arity: 1 })],
        [flag({ type: "statement", arity: 2 })],
      ),
    ).toEqual(["breaking flag-arity-changed --force"]);
    expect(flags([flag({ repeated: true })], [flag()])).toEqual([
      "breaking flag-no-longer-repeatable --force",
    ]);
    expect(flags([flag({ negatable: true })], [flag()])).toEqual([
      "breaking flag-no-longer-negatable --force",
    ]);
  });

  test("a flag that starts or stops printing a document breaks", () => {
    expect(
      flags(
        [flag({ printsDocument: false })],
        [flag({ printsDocument: true })],
      ),
    ).toEqual(["breaking flag-prints-document-changed --force"]);
    expect(
      flags(
        [flag({ printsDocument: true })],
        [flag({ printsDocument: false })],
      ),
    ).toEqual(["breaking flag-prints-document-changed --force"]);
  });

  test("a last release that did not list it compares nothing", () => {
    expect(flags([flag()], [flag({ printsDocument: true })])).toEqual([]);
  });

  test("lowering a GA flag's level breaks", () => {
    expect(flags([flag()], [flag({ maturity: "rc" })])).toEqual([
      "breaking maturity-lowered --force",
    ]);
  });

  test("a flag that moved to the shared flags is not removed", () => {
    expect(
      summary(side([command({ flags: [flag()] })]), {
        ...side([command()]),
        commandList: {
          sharedFlags: [flag()],
          groups: [],
          commands: [command()],
        },
      }),
    ).toEqual(["compatible flag-added --force"]);
  });

  test("a removed shared flag breaks once, not once per command", () => {
    const withShared = (shared: readonly ListedFlag[]): CompatSide => ({
      ...side([
        command(),
        command({ commandPath: "deploy", commandId: "deploy" }),
      ]),
      commandList: {
        sharedFlags: shared,
        groups: [],
        commands: [
          command(),
          command({ commandPath: "deploy", commandId: "deploy" }),
        ],
      },
    });
    const report = compare(
      withShared([flag({ name: "--json" })]),
      withShared([]),
    );
    expect(
      report.findings.map((f) => `${f.subject} ${f.status} ${f.kind} ${f.at}`),
    ).toEqual(["(shared flags) breaking flag-removed --json"]);
  });
});

describe("positional arguments", () => {
  const pos = (name: string, overrides = {}) => ({
    name,
    type: "string" as const,
    optional: false,
    variadic: false,
    ...overrides,
  });
  function positionals(
    oldPositionals: ReturnType<typeof pos>[],
    newPositionals: ReturnType<typeof pos>[],
  ): string[] {
    return one(
      command({ positionals: oldPositionals }),
      command({ positionals: newPositionals }),
    );
  }

  test("a removed positional breaks", () => {
    expect(positionals([pos("name")], [])).toEqual([
      "breaking positional-removed name",
    ]);
  });

  test("a renamed positional in the same place is help text", () => {
    expect(positionals([pos("name")], [pos("id")])).toEqual([]);
  });

  test("a moved positional breaks", () => {
    expect(positionals([pos("a"), pos("b")], [pos("b"), pos("a")])).toEqual([
      "breaking positional-moved a",
      "breaking positional-moved b",
    ]);
  });

  test("a positional made required or variadic breaks", () => {
    expect(positionals([pos("a", { optional: true })], [pos("a")])).toEqual([
      "breaking positional-made-required a",
    ]);
    expect(positionals([pos("a")], [pos("a", { variadic: true })])).toEqual([
      "breaking positional-made-variadic a",
    ]);
  });

  test("a new required positional breaks; a new optional one does not", () => {
    expect(positionals([], [pos("a")])).toEqual([
      "breaking positional-added-required a",
    ]);
    expect(positionals([], [pos("a", { optional: true })])).toEqual([
      "compatible positional-added a",
    ]);
  });
});

describe("below GA", () => {
  test("a command below GA may change in any way, and it is reported", () => {
    const old = command({ maturity: "preview", flags: [flag()] });
    expect(one(old, command({ maturity: "preview" }))).toEqual([
      "below-ga flag-removed --force",
    ]);
    expect(summary(side([old]), side([]))).toEqual([
      "below-ga command-removed",
    ]);
  });

  test("a flag below GA may change in any way", () => {
    expect(
      one(
        command({ flags: [flag({ maturity: "ea" })] }),
        command({ flags: [] }),
      ),
    ).toEqual(["below-ga flag-removed --force"]);
  });

  test("the level that counts is the last release's", () => {
    expect(
      one(
        command({ flags: [flag()] }),
        command({ maturity: "preview", flags: [] }),
      ),
    ).toEqual(["breaking maturity-lowered", "breaking flag-removed --force"]);
  });

  test("below GA does not fail the run", () => {
    const report = compare(side([command({ maturity: "rc" })]), side([]));
    expect(compatExitCode(report)).toBe(0);
  });
});

describe("result schemas", () => {
  const SCHEMA = "@prisma/x/cli/verify-output.schema.json";

  function schemas(
    oldDoc: JsonSchema,
    newDoc: JsonSchema,
    maturity: Maturity = "ga",
  ) {
    return summary(
      side([command({ outputSchema: SCHEMA, maturity })], {
        outputSchemas: { [SCHEMA]: oldDoc },
      }),
      side([command({ outputSchema: SCHEMA, maturity })], {
        outputSchemas: { [SCHEMA]: newDoc },
      }),
    );
  }

  const obj = (
    properties: Record<string, object>,
    required: string[] = Object.keys(properties),
  ) => ({ type: "object", properties, required });

  test("an unchanged schema reports nothing", () => {
    const doc = obj({ outcome: { enum: ["ok", "drift"] } });
    expect(schemas(doc, doc)).toEqual([]);
  });

  test("descriptions are help text", () => {
    expect(
      schemas(
        obj({ a: { type: "string", description: "old" } }),
        obj({ a: { type: "string", description: "new" } }),
      ),
    ).toEqual([]);
  });

  test("a removed property breaks; an added one does not", () => {
    expect(
      schemas(
        obj({ hash: { type: "string" } }),
        obj({ migrationHash: { type: "string" } }),
      ),
    ).toEqual([
      "breaking schema-property-removed $.hash",
      "compatible schema-property-added $.migrationHash",
    ]);
  });

  test("a changed type breaks", () => {
    expect(
      schemas(obj({ a: { type: "string" } }), obj({ a: { type: "number" } })),
    ).toEqual(["breaking schema-type-changed $.a"]);
  });

  test("optional made required, or required made optional, breaks", () => {
    const a = { a: { type: "string" } };
    expect(schemas(obj(a, []), obj(a, ["a"]))).toEqual([
      "breaking schema-property-made-required $.a",
    ]);
    expect(schemas(obj(a, ["a"]), obj(a, []))).toEqual([
      "breaking schema-property-made-optional $.a",
    ]);
  });

  test("a value added to a closed set breaks; a value removed does not", () => {
    expect(
      schemas(
        obj({ outcome: { enum: ["ok", "drift"] } }),
        obj({ outcome: { enum: ["ok", "missing"] } }),
      ),
    ).toEqual([
      "breaking schema-value-added $.outcome",
      "compatible schema-value-removed $.outcome",
    ]);
  });

  test("a changed const is a value added to a closed set", () => {
    expect(schemas(obj({ v: { const: 1 } }), obj({ v: { const: 2 } }))).toEqual(
      [
        "breaking schema-value-added $.v",
        "compatible schema-value-removed $.v",
      ],
    );
  });

  test("an enum is closed even when its description calls it open", () => {
    const set = (values: string[]) => ({
      enum: values,
      description:
        "Known values: a. An open set: a reader must expect new kinds.",
    });
    expect(
      schemas(obj({ k: set(["a"]) }), obj({ k: set(["a", "b"]) })),
    ).toEqual(["breaking schema-value-added $.k"]);
  });

  test("an open set is a string with no enum, and may take any value", () => {
    const open = { type: "string", description: "Known values: a, b." };
    expect(
      schemas(
        obj({ k: open }),
        obj({ k: { ...open, description: "Known values: a, b, c." } }),
      ),
    ).toEqual([]);
  });

  test("a closed set dropped for a free value breaks", () => {
    expect(
      schemas(
        obj({ k: { type: "string", enum: ["a"] } }),
        obj({ k: { type: "string" } }),
      ),
    ).toEqual(["breaking schema-value-added $.k"]);
  });

  test("items are compared", () => {
    expect(
      schemas(
        obj({
          list: { type: "array", items: obj({ id: { type: "string" } }) },
        }),
        obj({ list: { type: "array", items: obj({}) } }),
      ),
    ).toEqual(["breaking schema-property-removed $.list[].id"]);
  });

  test("a new variant breaks; a removed variant does not", () => {
    const ok = obj({ ok: { const: true }, result: { type: "object" } });
    const failed = obj({ ok: { const: false }, error: { type: "object" } });
    expect(schemas({ anyOf: [ok] }, { anyOf: [ok, failed] })).toEqual([
      "breaking schema-variant-added $(ok=false)",
    ]);
    expect(schemas({ oneOf: [ok, failed] }, { oneOf: [ok] })).toEqual([
      "compatible schema-variant-removed $(ok=false)",
    ]);
  });

  test("variants are paired by their constant fields, not their order", () => {
    const ok = obj({ ok: { const: true }, result: { type: "string" } });
    const failed = obj({ ok: { const: false }, error: { type: "object" } });
    const okChanged = obj({ ok: { const: true }, result: { type: "number" } });
    expect(
      schemas({ anyOf: [ok, failed] }, { anyOf: [failed, okChanged] }),
    ).toEqual(["breaking schema-type-changed $(ok=true).result"]);
  });

  test("one shape that became a choice of shapes gains a variant", () => {
    expect(
      schemas(
        obj({ d: { type: "string" } }),
        obj({ d: { anyOf: [{ type: "string" }, { type: "number" }] } }),
      ),
    ).toEqual(["breaking schema-variant-added $.d(number)"]);
  });

  test("$ref is followed into $defs", () => {
    const doc = (idType: string) => ({
      $defs: { item: obj({ id: { type: idType } }) },
      ...obj({ items: { type: "array", items: { $ref: "#/$defs/item" } } }),
    });
    expect(schemas(doc("string"), doc("number"))).toEqual([
      "breaking schema-type-changed $.items[].id",
    ]);
  });

  test("a recursive $ref terminates", () => {
    const doc = {
      $defs: {
        node: obj({
          children: { type: "array", items: { $ref: "#/$defs/node" } },
        }),
      },
      $ref: "#/$defs/node",
    };
    expect(schemas(doc, doc)).toEqual([]);
  });

  test("a change it cannot compare is reported for a person to check", () => {
    expect(
      schemas(
        obj({ code: { type: "string", pattern: "\\." } }),
        obj({ code: { type: "string", pattern: "^[A-Z]" } }),
      ),
    ).toEqual(["needs-manual-check schema-needs-manual-check $.code"]);
  });

  test("a keyword it does not handle, unchanged, passes", () => {
    const doc = obj({ code: { type: "string", pattern: "\\." } });
    expect(schemas(doc, doc)).toEqual([]);
  });

  test("a schema file that cannot be read is reported for a person to check", () => {
    expect(
      summary(
        side([command({ outputSchema: SCHEMA })], {
          outputSchemas: { [SCHEMA]: obj({}) },
        }),
        side([command({ outputSchema: SCHEMA })], {
          outputSchemas: { [SCHEMA]: undefined },
        }),
      ),
    ).toEqual(["needs-manual-check schema-needs-manual-check"]);
  });

  test("a command below GA may change its schema", () => {
    expect(schemas(obj({ a: { type: "string" } }), obj({}), "preview")).toEqual(
      ["below-ga schema-property-removed $.a"],
    );
  });

  test("a check by hand fails the run", () => {
    const report = compare(
      side([command({ outputSchema: SCHEMA })], {
        outputSchemas: { [SCHEMA]: { pattern: "a" } },
      }),
      side([command({ outputSchema: SCHEMA })], {
        outputSchemas: { [SCHEMA]: { pattern: "b" } },
      }),
    );
    expect(compatExitCode(report)).toBe(1);
  });
});

describe("the engine's schemas", () => {
  test("are compared, under their file name", () => {
    const report = compare(
      side([], {
        engineSchemas: {
          "envelope.schema.json": {
            type: "object",
            properties: { exitCode: { type: "number" } },
            required: ["exitCode"],
          },
          "diagnostic.schema.json": { type: "object" },
        },
      }),
      side([], {
        engineSchemas: {
          "envelope.schema.json": { type: "object", properties: {} },
        },
      }),
    );
    expect(
      report.findings.map(
        (f) => `${f.subject} ${f.status} ${f.kind} ${f.at ?? ""}`,
      ),
    ).toEqual([
      "envelope.schema.json breaking schema-property-removed $.exitCode",
      "diagnostic.schema.json breaking schema-removed ",
    ]);
  });
});

describe("the record of intended breaks", () => {
  const removed = { lastRelease: "8.0.0", breaks: [] } satisfies BreakRecord;
  const oldSide = side([command({ flags: [flag()] })]);
  const newSide = side([command()]);

  test("a recorded break passes, and says why", () => {
    const report = compare(oldSide, newSide, {
      ...removed,
      breaks: [
        {
          subject: "db verify",
          kind: "flag-removed",
          at: "--force",
          reason: "--force did nothing",
        },
      ],
    });
    expect(report.findings.map((f) => f.status)).toEqual<CompatStatus[]>([
      "recorded",
    ]);
    expect(report.findings[0]?.recordedBy?.reason).toBe("--force did nothing");
    expect(report.removableEntries).toEqual([]);
    expect(compatExitCode(report)).toBe(0);
  });

  test("an entry for another flag does not excuse the break", () => {
    const report = compare(oldSide, newSide, {
      ...removed,
      breaks: [
        {
          subject: "db verify",
          kind: "flag-removed",
          at: "--yes",
          reason: "x",
        },
      ],
    });
    expect(report.findings.map((f) => f.status)).toEqual(["breaking"]);
    expect(report.removableEntries.map((e) => e.at)).toEqual(["--yes"]);
    expect(compatExitCode(report)).toBe(1);
  });

  test("an entry that matches no break is removable, and does not fail", () => {
    const report = compare(oldSide, oldSide, {
      ...removed,
      breaks: [
        {
          subject: "db verify",
          kind: "flag-removed",
          at: "--force",
          reason: "x",
        },
      ],
    });
    expect(report.removableEntries).toHaveLength(1);
    expect(compatExitCode(report)).toBe(0);
  });

  test("a record written against an earlier release no longer applies", () => {
    const report = compareCli({
      old: oldSide,
      new: newSide,
      lastRelease: "8.0.1",
      record: {
        lastRelease: "8.0.0",
        breaks: [
          {
            subject: "db verify",
            kind: "flag-removed",
            at: "--force",
            reason: "x",
          },
        ],
      },
    });
    expect(report.recordIsStale).toBe(true);
    expect(report.findings.map((f) => f.status)).toEqual(["breaking"]);
    expect(report.removableEntries).toHaveLength(1);
  });
});

describe("parseBreakRecord", () => {
  test("accepts the documented shape", () => {
    const record = {
      lastRelease: "8.0.0-rc.43",
      breaks: [
        {
          subject: "deploy",
          kind: "flag-removed",
          at: "--stage",
          reason: "renamed to --environment",
        },
      ],
    };
    expect(parseBreakRecord(record)).toEqual({ record });
  });

  test("accepts an empty record", () => {
    expect(parseBreakRecord({ lastRelease: "8.0.0", breaks: [] })).toEqual({
      record: { lastRelease: "8.0.0", breaks: [] },
    });
  });

  test.each([
    ["not an object", []],
    ["no lastRelease", { breaks: [] }],
    ["no breaks", { lastRelease: "8.0.0" }],
    [
      "an entry without a reason",
      {
        lastRelease: "8.0.0",
        breaks: [{ subject: "x", kind: "flag-removed" }],
      },
    ],
    [
      "an empty reason",
      {
        lastRelease: "8.0.0",
        breaks: [{ subject: "x", kind: "flag-removed", reason: " " }],
      },
    ],
    [
      "an unknown kind",
      {
        lastRelease: "8.0.0",
        breaks: [{ subject: "x", kind: "flag-gone", reason: "y" }],
      },
    ],
    [
      "a kind that never breaks",
      {
        lastRelease: "8.0.0",
        breaks: [{ subject: "x", kind: "flag-added", reason: "y" }],
      },
    ],
  ])("refuses %s", (_name, value) => {
    expect(parseBreakRecord(value)).toHaveProperty("error");
  });
});

describe("renderCompat", () => {
  test("names the command, the change, old and new values, and counts", () => {
    const text = renderCompat(
      compare(
        side([command({ flags: [flag({ type: "string", default: "a" })] })]),
        side([command({ flags: [flag({ type: "string", default: "b" })] })]),
      ),
    );
    expect(text).toContain("db verify");
    expect(text).toContain("--force");
    expect(text).toContain('"a"');
    expect(text).toContain('"b"');
    expect(text).toContain("1 breaking");
  });
});

describe("review round 1", () => {
  const SCHEMA = "@prisma/x/cli/verify-output.schema.json";
  const schemas = (oldDoc: JsonSchema, newDoc: JsonSchema) =>
    summary(
      side([command({ outputSchema: SCHEMA })], {
        outputSchemas: { [SCHEMA]: oldDoc },
      }),
      side([command({ outputSchema: SCHEMA })], {
        outputSchemas: { [SCHEMA]: newDoc },
      }),
    );
  const obj = (
    properties: Record<string, JsonSchema>,
    required: string[] = Object.keys(properties),
  ) => ({ type: "object", properties, required });

  test("a $ref used in two places and inlined in both is compared in both", () => {
    const shared = obj({ x: { type: "string" }, y: { type: "string" } });
    const oldDoc = {
      $defs: { d: shared },
      ...obj({ a: { $ref: "#/$defs/d" }, b: { $ref: "#/$defs/d" } }),
    };
    const newDoc = obj({ a: shared, b: obj({ y: { type: "string" } }) });
    expect(schemas(oldDoc, newDoc)).toEqual([
      "breaking schema-property-removed $.b.x",
    ]);
  });

  test("a keyword it does not handle is compared through its $refs", () => {
    const doc = (props: Record<string, JsonSchema>) => ({
      $defs: { base: obj(props) },
      allOf: [{ $ref: "#/$defs/base" }],
    });
    expect(schemas(doc({ a: { type: "string" } }), doc({}))).toEqual([
      "needs-manual-check schema-needs-manual-check $",
    ]);
  });

  test("keywords beside anyOf are compared", () => {
    const variants = [{ type: "string" }, { type: "object" }];
    expect(
      schemas(
        { anyOf: variants, ...obj({ a: { type: "string" } }) },
        { anyOf: variants, ...obj({}) },
      ),
    ).toEqual(["breaking schema-property-removed $.a"]);
    expect(
      schemas(
        { anyOf: variants, pattern: "a" },
        { anyOf: variants, pattern: "b" },
      ),
    ).toEqual(["needs-manual-check schema-needs-manual-check $"]);
  });

  test("a new event kind, which the open event already allowed, is compatible", () => {
    const known = (kinds: string[]) =>
      kinds.map((kind) =>
        obj({ kind: { const: kind }, data: { type: "string" } }),
      );
    const other = (kinds: string[]) =>
      obj({
        kind: { type: "string", pattern: `^(?!(?:${kinds.join("|")})$)` },
      });
    expect(
      schemas(
        { anyOf: [...known(["start"]), other(["start"])] },
        {
          anyOf: [
            ...known(["start", "progress"]),
            other(["start", "progress"]),
          ],
        },
      ),
    ).toEqual([
      'compatible schema-variant-split-out $(kind="progress")',
      'compatible schema-property-added $(kind="progress").data',
    ]);
  });

  describe("a split-out event is held to the open event it came from", () => {
    const open = (kinds: string) =>
      obj({
        commandId: { type: "string" },
        kind: { type: "string", pattern: `^(?!(?:${kinds})$)` },
        timestamp: { type: "string" },
      });
    const event = (properties: Record<string, JsonSchema>) =>
      obj({ kind: { const: "foo" }, ...properties });

    test("dropping a field the open event required breaks", () => {
      expect(
        schemas(
          { anyOf: [open("start")] },
          {
            anyOf: [
              open("start|foo"),
              event({ timestamp: { type: "string" } }),
            ],
          },
        ),
      ).toEqual([
        'compatible schema-variant-split-out $(kind="foo")',
        'breaking schema-property-removed $(kind="foo").commandId',
      ]);
    });

    test("changing a field's type breaks", () => {
      expect(
        schemas(
          { anyOf: [open("start")] },
          {
            anyOf: [
              open("start|foo"),
              event({
                commandId: { type: "string" },
                timestamp: { type: "number" },
              }),
            ],
          },
        ),
      ).toEqual([
        'compatible schema-variant-split-out $(kind="foo")',
        'breaking schema-type-changed $(kind="foo").timestamp',
      ]);
    });
  });

  test("a new variant no old variant allowed still breaks", () => {
    const v = (kind: string) => obj({ kind: { const: kind } });
    expect(
      schemas({ anyOf: [v("start")] }, { anyOf: [v("start"), v("progress")] }),
    ).toEqual(['breaking schema-variant-added $(kind="progress")']);
  });

  test("a pattern that excludes more known values is compatible", () => {
    expect(
      schemas(
        obj({ k: { type: "string", pattern: "^(?!(?:a|b)$)" } }),
        obj({ k: { type: "string", pattern: "^(?!(?:a|b|c)$)" } }),
      ),
    ).toEqual([]);
    expect(
      schemas(
        obj({ k: { type: "string", pattern: "^(?!(?:a|b)$)" } }),
        obj({ k: { type: "string", pattern: "^(?!(?:a)$)" } }),
      ),
    ).toEqual(["needs-manual-check schema-needs-manual-check $.k"]);
  });

  test("a new flag on a command below GA is below GA", () => {
    expect(
      one(
        command({ maturity: "preview" }),
        command({ maturity: "preview", flags: [flag({ optional: false })] }),
      ),
    ).toEqual(["below-ga flag-added-required --force"]);
  });

  test("a positional that stops being variadic breaks", () => {
    const pos = (variadic: boolean) => ({
      name: "a",
      type: "string",
      optional: false,
      variadic,
    });
    expect(
      one(
        command({ positionals: [pos(true)] }),
        command({ positionals: [pos(false)] }),
      ),
    ).toEqual(["breaking positional-no-longer-variadic a"]);
  });

  test("a missing or unknown level counts as GA", () => {
    const unknown = { maturity: "beta" as Maturity };
    expect(summary(side([command(unknown)]), side([]))).toEqual([
      "breaking command-removed",
    ]);
    const missing = { maturity: undefined as unknown as Maturity };
    expect(
      one(command({ ...missing, flags: [flag(missing)] }), command()),
    ).toEqual(["breaking flag-removed --force"]);
  });

  test("an entry matches only the old and new values it names", () => {
    const f = flag({ type: "string", default: "a" });
    const oldSide = side([command({ flags: [f] })]);
    const entry = {
      subject: "db verify",
      kind: "flag-default-changed" as const,
      at: "--force",
      old: "a",
      new: "b",
      reason: "b is safer",
    };
    const record = { lastRelease: "8.0.0", breaks: [entry] };
    expect(
      summary(
        oldSide,
        side([command({ flags: [{ ...f, default: "b" }] })]),
        record,
      ),
    ).toEqual(["recorded flag-default-changed --force"]);
    expect(
      summary(
        oldSide,
        side([command({ flags: [{ ...f, default: "c" }] })]),
        record,
      ),
    ).toEqual(["breaking flag-default-changed --force"]);
  });
});
