/**
 * Data lines given as fields, which the engine escapes and joins with
 * tabs; commands that print a document raw; the maturity level a
 * command or flag declares, as help states it; and the declaration of a
 * command's result schema.
 */
import {
  type DataLine,
  defineCommand,
  defineServerCommand,
  defineSessionCommand,
  flag,
} from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { createTestCli } from "@prisma/cli-engine/testing";
import { describe, expect, test } from "vitest";

function printing(lines: readonly DataLine[], printsDocument?: true) {
  return defineCommand({
    help: { summary: "Prints data lines" },
    ...(printsDocument === undefined ? {} : { printsDocument }),
    handler: async (_args, ctx) =>
      ok(
        ctx.present(
          { data: {} },
          {
            human: () => [],
            stdout: () => lines,
            json: () => ({}),
            next: () => [],
          },
        ),
      ),
  });
}

describe("data lines given as fields", () => {
  test("each field is escaped and the fields are joined with tabs", async () => {
    const cli = createTestCli({
      commands: {
        list: printing([
          ["a\tb", "c\\d", "e\nf", "g\rh"],
          [1, true, null, undefined, "x"],
        ]),
      },
    });

    const result = await cli.run(["list"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("a\\tb\tc\\\\d\te\\nf\tg\\rh\n1\ttrue\t\t\tx\n");
    expect(result.presented?.presentation.stdout).toEqual([
      "a\\tb\tc\\\\d\te\\nf\tg\\rh",
      "1\ttrue\t\t\tx",
    ]);
  });

  test("a line given as a string is written unchanged", async () => {
    const cli = createTestCli({
      commands: { list: printing(["already\\tescaped\tfield"]) },
    });

    const result = await cli.run(["list"]);

    expect(result.stdout).toBe("already\\tescaped\tfield\n");
  });

  test("one terminal for both streams still skips the lines", async () => {
    const cli = createTestCli({
      commands: { list: printing([["a", "b"]]) },
    });

    const result = await cli.run(["list"], {
      isTty: { stdout: true, stderr: true },
    });

    expect(result.stdout).toBe("");
  });

  test("Markdown output does not print data lines", async () => {
    const cli = createTestCli({
      commands: { list: printing([["a", "b"]]) },
    });

    const result = await cli.run(["list", "--format", "markdown"]);

    expect(result.stdout).not.toContain("a\tb");
  });
});

describe("a command that prints a document", () => {
  test("is declared on the definition, false by default", () => {
    expect(printing([], true).printsDocument).toBe(true);
    expect(printing([]).printsDocument).toBe(false);
    expect(
      defineSessionCommand({
        help: { summary: "s" },
        handler: async () => ok(undefined),
      }).printsDocument,
    ).toBe(false);
    expect(
      defineServerCommand({ help: { summary: "s" }, handler: async () => 0 })
        .printsDocument,
    ).toBe(false);
  });

  test("writes its string lines raw", async () => {
    const cli = createTestCli({
      commands: { print: printing(["{", '  "a": "\\t"', "}"], true) },
    });

    const result = await cli.run(["print"]);

    expect(result.stdout).toBe('{\n  "a": "\\t"\n}\n');
  });

  test("a line of fields from it is an engine bug naming the command", async () => {
    const cli = createTestCli({
      commands: { print: printing([["a", "b"]], true) },
    });

    const result = await cli.run(["print", "--format", "human"]);

    expect(result.exitCode).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("CLI.INTERNAL_ERROR");
    expect(result.stderr).toContain("'print'");
  });
});

function graph(lines: readonly DataLine[]) {
  return defineCommand({
    help: { summary: "Prints a graph" },
    args: {
      flags: {
        dot: flag.boolean({ brief: "Print DOT", printsDocument: true }),
      },
    },
    handler: async (_args, ctx) =>
      ok(
        ctx.present(
          { data: {} },
          {
            human: () => [],
            stdout: () => lines,
            json: () => ({}),
            next: () => [],
          },
        ),
      ),
  });
}

describe("a flag that makes the command print a document", () => {
  test("a run with the flag is refused a line of fields", async () => {
    const cli = createTestCli({ commands: { graph: graph([["a", "b"]]) } });

    const result = await cli.run(["graph", "--dot", "--format", "human"]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("CLI.INTERNAL_ERROR");
    expect(result.stderr).toContain("'graph'");
  });

  test("a run without it prints data lines", async () => {
    const cli = createTestCli({ commands: { graph: graph([["a", "b"]]) } });

    const result = await cli.run(["graph"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("a\tb\n");
  });

  test("a run with it writes its string lines raw", async () => {
    const cli = createTestCli({
      commands: { graph: graph(["digraph {", '  "a\tb";', "}"]) },
    });

    const result = await cli.run(["graph", "--dot"]);

    expect(result.stdout).toBe('digraph {\n  "a\tb";\n}\n');
  });

  test("a command that already prints a document cannot declare one", () => {
    expect(() =>
      defineCommand({
        help: { summary: "s" },
        printsDocument: true,
        args: {
          flags: { dot: flag.boolean({ brief: "b", printsDocument: true }) },
        },
        handler: async () => {
          throw new Error("unreachable");
        },
      }),
    ).toThrow("flag 'dot' declares printsDocument");
  });

  test("only a boolean flag can declare one", () => {
    const untyped = flag.enum as unknown as (spec: object) => unknown;
    expect(() =>
      untyped({ brief: "b", values: ["a"], printsDocument: true }),
    ).toThrow("a enum flag cannot declare printsDocument");
  });

  test("a flag spec an older engine built, with no such field, prints data lines", async () => {
    const older = Object.freeze({
      type: "boolean",
      brief: "Print DOT",
      placeholder: undefined,
      alias: undefined,
      default: undefined,
      values: undefined,
      maturity: "ga",
    }) as unknown as ReturnType<typeof flag.boolean>;
    const cmd = defineCommand({
      help: { summary: "Prints a graph" },
      args: { flags: { dot: older } },
      handler: async (_args, ctx) =>
        ok(
          ctx.present(
            { data: {} },
            {
              human: () => [],
              stdout: () => [["a", "b"]],
              json: () => ({}),
              next: () => [],
            },
          ),
        ),
    });
    const cli = createTestCli({ commands: { graph: cmd } });

    const result = await cli.run(["graph", "--dot"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("a\tb\n");
  });

  test("a session or server command cannot declare one", () => {
    const flags = {
      dot: flag.boolean({ brief: "b", printsDocument: true }),
    };
    expect(() =>
      defineSessionCommand({
        help: { summary: "s" },
        args: { flags },
        handler: async () => ok(undefined),
      }),
    ).toThrow("a session command prints no data lines");
    expect(() =>
      defineServerCommand({
        help: { summary: "s" },
        args: { flags },
        handler: async () => 0,
      }),
    ).toThrow("a server command prints no data lines");
  });
});

describe("the result schema entrypoint", () => {
  test("is declared on the definition, undefined by default", () => {
    const declared = defineCommand({
      help: { summary: "Init" },
      outputSchema: "@prisma/orm-toolchain/cli/init-output",
      handler: async (_args, ctx) =>
        ok(
          ctx.present(
            { data: {} },
            {
              human: () => [],
              stdout: () => [],
              json: () => ({}),
              next: () => [],
            },
          ),
        ),
    });

    expect(declared.outputSchema).toBe("@prisma/orm-toolchain/cli/init-output");
    expect(printing([]).outputSchema).toBeUndefined();
  });
});

describe("maturity", () => {
  const preview = defineCommand({
    help: { summary: "Try the new thing" },
    maturity: "preview",
    args: {
      flags: {
        turbo: flag.boolean({ brief: "Go faster", maturity: "ea" }),
        plain: flag.string({ brief: "A settled flag" }),
        mode: flag.enum({
          brief: "How to build",
          values: ["fast", "safe"],
          default: "safe",
          maturity: "ea",
        }),
      },
    },
    handler: async (_args, ctx) =>
      ok(
        ctx.present(
          { data: {} },
          {
            human: () => [],
            stdout: () => [],
            json: () => ({}),
            next: () => [],
          },
        ),
      ),
  });
  const candidate = defineSessionCommand({
    help: { summary: "Watch for changes" },
    maturity: "rc",
    handler: async () => ok(undefined),
  });
  const settled = printing([]);

  function cli() {
    return createTestCli({
      commands: {
        "tool new": preview,
        "tool watch": candidate,
        "tool list": settled,
      },
      groups: { tool: { brief: "Tools" } },
    });
  }

  test("defaults to GA on definitions and flags", () => {
    expect(settled.maturity).toBe("ga");
    expect(preview.maturity).toBe("preview");
    expect(candidate.maturity).toBe("rc");
    expect(
      defineServerCommand({ help: { summary: "s" }, handler: async () => 0 })
        .maturity,
    ).toBe("ga");
    expect(preview.args.flags.turbo).toMatchObject({ maturity: "ea" });
    expect(preview.args.flags.plain).toMatchObject({ maturity: "ga" });
  });

  test("a group listing states each level below GA", async () => {
    const result = await cli().run(["tool", "--help"]);

    const lines = result.stdout.split("\n");
    expect(lines.find((line) => line.includes("new"))).toContain(
      "(maturity: Preview)",
    );
    expect(lines.find((line) => line.includes("watch"))).toContain(
      "(maturity: Release Candidate)",
    );
    expect(lines.find((line) => line.includes("list"))).not.toContain("(");
  });

  test("a command's own card states its level, what it promises and where the policy is", async () => {
    const result = await cli().run(["tool", "new", "--help"]);

    expect(result.stdout).toContain(
      "Maturity: Preview. This command may change or be removed in any release.",
    );
    expect(result.stdout).toContain(
      "https://www.prisma.io/docs/versioning-and-support",
    );
  });

  test("a Release Candidate's card says a breaking change is not expected but possible", async () => {
    const result = await cli().run([
      "tool",
      "watch",
      "--help",
      "--format",
      "markdown",
    ]);

    expect(result.stdout).toContain(
      "Maturity: Release Candidate. No breaking change is expected, but one is still possible before this command reaches GA. See https://www.prisma.io/docs/versioning-and-support",
    );
  });

  test("a GA command's card says nothing about maturity", async () => {
    const result = await cli().run(["tool", "list", "--help"]);

    expect(result.stdout).not.toContain("aturity");
  });

  test("a flag states its level beside its brief", async () => {
    const result = await cli().run(["tool", "new", "--help"]);

    const lines = result.stdout.split("\n");
    expect(lines.find((line) => line.includes("--turbo"))).toContain(
      "(maturity: Early Access)",
    );
    expect(lines.find((line) => line.includes("--plain"))).not.toContain(
      "Access",
    );
    expect(lines.find((line) => line.includes("--mode"))).toContain(
      "(maturity: Early Access; fast|safe; default: safe)",
    );
  });

  test("Markdown help states the same levels", async () => {
    const card = await cli().run([
      "tool",
      "new",
      "--help",
      "--format",
      "markdown",
    ]);
    const listing = await cli().run(["tool", "--help", "--format", "markdown"]);

    expect(card.stdout).toContain(
      "Maturity: Preview. This command may change or be removed in any release. See https://www.prisma.io/docs/versioning-and-support",
    );
    expect(card.stdout).toContain("(maturity: Early Access)");
    expect(listing.stdout).toContain("(maturity: Preview)");
  });
});
