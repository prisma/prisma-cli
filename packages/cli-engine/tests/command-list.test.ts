/**
 * `--help --json` prints the command list: one envelope whose result
 * lists the commands as data, for the whole CLI or for one part of it.
 */
import {
  type CommandList,
  defineCommand,
  defineCommandFamily,
  defineServerCommand,
  defineSessionCommand,
  flag,
  positional,
} from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { createTestCli } from "@prisma/cli-engine/testing";
import { describe, expect, test } from "vitest";

const present = {
  human: () => [],
  stdout: () => [],
  json: () => ({}),
  next: () => [],
};

const status = defineCommand({
  help: { summary: "Show migration status" },
  exitCodes: { 5: "pending migrations", 4: "drift" },
  outputSchema: "@prisma/orm-toolchain/cli/status-output",
  args: {
    flags: {
      dryRun: flag.boolean({ brief: "Plan only", alias: "n" }),
      schema: flag.requiredString({ brief: "The schema", placeholder: "path" }),
      mode: flag.enum({
        brief: "The mode",
        values: ["fast", "safe"],
        default: "safe",
        maturity: "preview",
      }),
      tag: flag.repeated({ brief: "A tag" }),
      limit: flag.number({ brief: "How many", default: 10 }),
      prompt: flag.optionalBoolean({ brief: "Ask first" }),
    },
    positionals: {
      name: positional.optionalString({ brief: "Which", placeholder: "name" }),
    },
  },
  statements: { delete: { arity: 1, brief: "Delete it" } },
  handler: async (_args, ctx) =>
    ok(ctx.present({ data: {}, exitCode: 0 }, present)),
});

const print = defineCommand({
  help: { summary: "Print the contract" },
  printsDocument: true,
  maturity: "ea",
  args: {
    positionals: {
      files: positional.variadic({ brief: "Files", placeholder: "file" }),
    },
  },
  handler: async (_args, ctx) => ok(ctx.present({ data: {} }, present)),
});

const dev = defineSessionCommand({
  help: { summary: "Run the dev server" },
  maySpawn: true,
  outputSchema: "@prisma/composer-cli/cli/dev-output.schema.json",
  handler: async () => ok(undefined),
});

const lsp = defineServerCommand({
  help: { summary: "Speak LSP" },
  handler: async () => 0,
});

function cli() {
  return createTestCli({
    commandFamilies: [
      defineCommandFamily({
        commands: { status },
        redirects: [{ from: "migration apply", replacement: "migration up" }],
      }),
    ],
    commands: {
      "migration status": status,
      "contract print": print,
      dev,
      lsp,
    },
    groups: {
      migration: { brief: "Migrations" },
      contract: { brief: "Contracts" },
    },
  });
}

function list(result: Awaited<ReturnType<ReturnType<typeof cli>["run"]>>) {
  if (result.envelope === undefined || !result.envelope.ok) {
    throw new Error(`expected a completed envelope, got ${result.stdout}`);
  }
  return result.envelope.result as CommandList;
}

describe("--help --json", () => {
  test("prints one bare envelope with commandId help", async () => {
    const result = await cli().run(["--help", "--json"]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.json).toHaveLength(1);
    expect(result.envelope).toMatchObject({
      formatVersion: 1,
      ok: true,
      commandId: "help",
      exitCode: 0,
    });
  });

  test("lists every command, sorted by path, and no retired path", async () => {
    const result = list(await cli().run(["--help", "--json"]));

    expect(result.commands.map((command) => command.commandPath)).toEqual([
      "contract print",
      "dev",
      "lsp",
      "migration status",
    ]);
    expect(result.groups).toEqual([
      { groupPath: "contract", brief: "Contracts" },
      { groupPath: "migration", brief: "Migrations" },
    ]);
  });

  test("describes a result command in full", async () => {
    const result = list(await cli().run(["--help", "--json"]));

    expect(
      result.commands.find(
        (command) => command.commandId === "migration.status",
      ),
    ).toEqual({
      commandPath: "migration status",
      commandId: "migration.status",
      kind: "result",
      summary: "Show migration status",
      maturity: "ga",
      streams: false,
      runsUntilStopped: false,
      maySpawn: false,
      printsDocument: false,
      takesSharedFlags: true,
      promisedEvents: [],
      outputSchema: "@prisma/orm-toolchain/cli/status-output",
      flags: [
        {
          name: "--dry-run",
          type: "boolean",
          brief: "Plan only",
          alias: "-n",
          default: false,
          optional: true,
          repeated: false,
          negatable: false,
          maturity: "ga",
          printsDocument: false,
        },
        {
          name: "--schema",
          type: "string",
          brief: "The schema",
          optional: false,
          repeated: false,
          negatable: false,
          maturity: "ga",
          printsDocument: false,
        },
        {
          name: "--mode",
          type: "enum",
          brief: "The mode",
          values: ["fast", "safe"],
          default: "safe",
          optional: true,
          repeated: false,
          negatable: false,
          maturity: "preview",
          printsDocument: false,
        },
        {
          name: "--tag",
          type: "string",
          brief: "A tag",
          optional: true,
          repeated: true,
          negatable: false,
          maturity: "ga",
          printsDocument: false,
        },
        {
          name: "--limit",
          type: "number",
          brief: "How many",
          default: 10,
          optional: true,
          repeated: false,
          negatable: false,
          maturity: "ga",
          printsDocument: false,
        },
        {
          name: "--prompt",
          type: "boolean",
          brief: "Ask first",
          optional: true,
          repeated: false,
          negatable: true,
          maturity: "ga",
          printsDocument: false,
        },
        {
          name: "--delete",
          type: "statement",
          brief: "Delete it",
          arity: 1,
          optional: true,
          repeated: true,
          negatable: false,
          maturity: "ga",
          printsDocument: false,
        },
      ],
      positionals: [
        { name: "name", type: "string", optional: true, variadic: false },
      ],
      exitCodes: [
        { code: 4, meaning: "drift" },
        { code: 5, meaning: "pending migrations" },
      ],
    });
  });

  test("states what each kind of command declares", async () => {
    const result = list(await cli().run(["--help", "--json"]));
    const byId = (id: string) =>
      result.commands.find((command) => command.commandId === id);

    expect(byId("contract.print")).toMatchObject({
      kind: "result",
      maturity: "ea",
      printsDocument: true,
      positionals: [
        { name: "files", type: "string", optional: true, variadic: true },
      ],
      exitCodes: [],
    });
    expect(byId("contract.print")).not.toHaveProperty("outputSchema");
    expect(byId("dev")).toMatchObject({
      kind: "session",
      streams: true,
      runsUntilStopped: true,
      maySpawn: true,
      takesSharedFlags: true,
      outputSchema: "@prisma/composer-cli/cli/dev-output.schema.json",
    });
    expect(byId("lsp")).toMatchObject({
      kind: "server",
      promisedEvents: [],
      streams: false,
      takesSharedFlags: false,
    });
  });

  test("lists the shared flags once, at the top", async () => {
    const result = list(await cli().run(["--help", "--json"]));

    expect(result.sharedFlags.map((shared) => shared.name)).toEqual([
      "--format",
      "--json",
      "--log-level",
      "--verbose",
      "--quiet",
      "--yes",
      "--confirm",
      "--interactive",
      "--color",
      "--config",
      "--help",
      "--version",
    ]);
    expect(
      result.sharedFlags.find((shared) => shared.name === "--format"),
    ).toMatchObject({ type: "enum", values: ["human", "json", "markdown"] });
    expect(
      result.sharedFlags.find((shared) => shared.name === "--verbose"),
    ).toMatchObject({ alias: "-v", type: "boolean" });
    expect(
      result.commands.every((command) =>
        command.flags.every((declared) => declared.name !== "--json"),
      ),
    ).toBe(true);
  });

  test("on a group lists only that part", async () => {
    const result = list(await cli().run(["migration", "--help", "--json"]));

    expect(result.commands.map((command) => command.commandPath)).toEqual([
      "migration status",
    ]);
    expect(result.groups).toEqual([
      { groupPath: "migration", brief: "Migrations" },
    ]);
    expect(result.sharedFlags.length).toBeGreaterThan(0);
  });

  test("on a command lists only that command", async () => {
    const result = list(
      await cli().run(["migration", "status", "--help", "--json"]),
    );

    expect(result.commands.map((command) => command.commandId)).toEqual([
      "migration.status",
    ]);
  });

  test("a bare group with --json is the group's list", async () => {
    const result = await cli().run(["migration", "--json"]);

    expect(result.exitCode).toBe(0);
    expect(list(result).commands.map((command) => command.commandId)).toEqual([
      "migration.status",
    ]);
  });

  test("an unknown path lists as far as the path is recognised", async () => {
    const result = list(
      await cli().run(["migration", "frobnicate", "--help", "--json"]),
    );

    expect(result.commands.map((command) => command.commandId)).toEqual([
      "migration.status",
    ]);
  });

  test("human and Markdown help are unchanged", async () => {
    const human = await cli().run(["--help"]);
    const markdown = await cli().run(["--help", "--format", "markdown"]);

    expect(human.json).toEqual([]);
    expect(human.stdout).toContain("migration");
    expect(markdown.stdout).toContain("# prisma-test");
  });
});

describe("negatable flags", () => {
  test("the parser accepts --no- exactly for the flags listed as negatable", async () => {
    const listed = list(await cli().run(["--help", "--json"]));
    const status = listed.commands.find(
      (command) => command.commandId === "migration.status",
    );
    const booleans = [
      ...(status?.flags ?? []),
      ...listed.sharedFlags.filter(
        (shared) => shared.name !== "--help" && shared.name !== "--version",
      ),
    ].filter((declared) => declared.type === "boolean");

    const outcomes = await Promise.all(
      booleans.map(async (declared) => {
        const result = await cli().run([
          "migration",
          "status",
          "--schema",
          "s",
          `--no-${declared.name.slice(2)}`,
          "--format",
          "json",
        ]);
        return { flag: declared.name, accepted: result.exitCode === 0 };
      }),
    );
    expect(outcomes).toEqual(
      booleans.map((declared) => ({
        flag: declared.name,
        accepted: declared.negatable,
      })),
    );
    expect(booleans.map((declared) => declared.name)).toEqual(
      expect.arrayContaining(["--dry-run", "--prompt", "--json", "--color"]),
    );
  });
});

describe("promised events", () => {
  const presentNothing = {
    human: () => [],
    stdout: () => [],
    json: () => ({}),
    next: () => [],
  };

  test("a command that does not stream cannot promise events", () => {
    expect(() =>
      defineCommand({
        help: { summary: "x" },
        promisedEvents: ["endpoint"],
        handler: async (_args, ctx) =>
          ok(ctx.present({ data: {} }, presentNothing)),
      }),
    ).toThrow("promisedEvents");
  });

  test("the command list reports them, as [] when there are none", async () => {
    const login = defineCommand({
      help: { summary: "Sign in" },
      streams: true,
      promisedEvents: ["endpoint"],
      handler: async (_args, ctx) =>
        ok(ctx.present({ data: {} }, presentNothing)),
    });
    const watch = defineSessionCommand({
      help: { summary: "Watch" },
      promisedEvents: ["status"],
      handler: async () => ok(undefined),
    });
    const listed = await createTestCli({
      commands: { login, watch, plain: print },
    }).run(["--help", "--json"]);
    const commands = list(listed).commands;

    expect(commands.find((c) => c.commandId === "login")).toMatchObject({
      promisedEvents: ["endpoint"],
    });
    expect(commands.find((c) => c.commandId === "watch")).toMatchObject({
      promisedEvents: ["status"],
    });
    expect(commands.find((c) => c.commandId === "plain")).toMatchObject({
      promisedEvents: [],
    });
  });
});

test("a flag that makes the command print a document says so", async () => {
  const graph = defineCommand({
    help: { summary: "Show the graph" },
    args: {
      flags: {
        dot: flag.boolean({ brief: "Print DOT", printsDocument: true }),
      },
    },
    handler: async (_args, ctx) => ok(ctx.present({ data: {} }, present)),
  });
  const result = list(
    await createTestCli({ commands: { graph } }).run(["--help", "--json"]),
  );

  const [command] = result.commands;
  expect(command?.printsDocument).toBe(false);
  expect(command?.flags).toEqual([
    expect.objectContaining({ name: "--dot", printsDocument: true }),
  ]);
  expect(
    result.sharedFlags.every((shared) => shared.printsDocument === false),
  ).toBe(true);
});
