/**
 * The JSON output forms ADR 0008 promises: a result command prints one
 * bare envelope, a command that streams prints a `start` event, its
 * events and a `result` event, and a server command takes no output
 * format. Also the envelope's own fields and how a signal settles.
 */
import {
  type CompletedEnvelope,
  defineCommand,
  defineCommandFamily,
  defineServerCommand,
  defineSessionCommand,
  exitWithChildStatus,
  FORMAT_VERSION,
} from "@prisma/cli-engine";
import { CliStructuredError, notOk, ok } from "@prisma/cli-engine/protocol";
import { createTestCli, type TestCli } from "@prisma/cli-engine/testing";
import { describe, expect, test } from "vitest";

const EPOCH = () => new Date(0);
const T0 = "1970-01-01T00:00:00.000Z";

type RunResult = Awaited<ReturnType<TestCli["run"]>>;

function signalDone(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

function stdoutLines(result: RunResult): unknown[] {
  return result.stdout
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line));
}

function presenting<T>(json: T) {
  return {
    human: () => [],
    stdout: () => [],
    json: () => json,
    next: () => [],
  };
}

const greet = defineCommand({
  help: { summary: "Greet" },
  handler: async (_args, ctx) => {
    ctx.report({ kind: "message", severity: "info", text: "greeting" });
    ctx.report({ kind: "step-started", step: "greet" });
    return ok(ctx.present({ data: {} }, presenting({ greeting: "hi" })));
  },
});

const nothing = defineCommand({
  help: { summary: "Reports nothing" },
  handler: async (_args, ctx) =>
    ok(ctx.present({ data: {} }, presenting(undefined))),
});

const nullish = defineCommand({
  help: { summary: "Reports null" },
  handler: async (_args, ctx) =>
    ok(ctx.present({ data: {} }, presenting(null))),
});

const deploy = defineCommand({
  help: { summary: "Streams its progress" },
  streams: true,
  handler: async (_args, ctx) => {
    ctx.report({ kind: "message", severity: "info", text: "deploying" });
    return ok(ctx.present({ data: {} }, presenting({ url: "https://x" })));
  },
});

const signedIn = defineCommand({
  help: { summary: "Needs a credential" },
  needs: { credentials: true },
  handler: async (_args, ctx) => ok(ctx.present({ data: {} }, presenting({}))),
});

const probe = defineCommand({
  help: { summary: "Declares a statement" },
  statements: { delete: { arity: 1 } },
  handler: async (_args, ctx) => ok(ctx.present({ data: {} }, presenting({}))),
});

const status = defineCommand({
  help: { summary: "Show status" },
  handler: async (_args, ctx) => ok(ctx.present({ data: {} }, presenting({}))),
});

/** A result command whose handler catches the signal and returns. */
const waits = defineCommand({
  help: { summary: "Waits for a signal, then returns ok" },
  handler: async (_args, ctx) => {
    ctx.report({ kind: "status", subject: "waits", status: "waiting" });
    await signalDone(ctx.signal);
    return ok(ctx.present({ data: {} }, presenting({ stopped: true })));
  },
});

/** A result command that runs until stopped, as Composer's dev does. */
const dev = defineCommand({
  help: { summary: "Runs until stopped" },
  runsUntilStopped: true,
  handler: async (_args, ctx) => {
    ctx.report({ kind: "status", subject: "dev", status: "listening" });
    await signalDone(ctx.signal);
    return ok(ctx.present({ data: {} }, presenting({ stopped: true })));
  },
});

const devThrows = defineCommand({
  help: { summary: "Runs until stopped, then throws the abort" },
  runsUntilStopped: true,
  handler: async (_args, ctx) => {
    ctx.report({ kind: "status", subject: "dev", status: "listening" });
    await signalDone(ctx.signal);
    throw ctx.signal.reason;
  },
});

const session = defineSessionCommand({
  help: { summary: "A session" },
  handler: async (_args, ctx) => {
    ctx.report({ kind: "status", subject: "session", status: "listening" });
    await signalDone(ctx.signal);
    throw new DOMException("aborted", "AbortError");
  },
});

const converge = defineCommand({
  help: { summary: "Hands the terminal to a child" },
  maySpawn: true,
  handler: async (_args, ctx) => {
    await ctx.spawn({ command: "alchemy", args: ["deploy"] });
    return ok(exitWithChildStatus());
  },
});

const lsp = defineServerCommand({
  help: { summary: "Speaks a foreign protocol" },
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
      greet,
      nothing,
      nullish,
      deploy,
      signedIn,
      probe,
      waits,
      dev,
      devThrows,
      session,
      converge,
      lsp,
      "migration status": status,
    },
    groups: { migration: { brief: "Migrations" } },
    now: EPOCH,
  });
}

async function runStopped(
  argv: readonly string[],
  signal: "SIGINT" | "SIGTERM" = "SIGINT",
): Promise<RunResult> {
  const controller = new AbortController();
  return cli().run(argv, {
    abort: controller.signal,
    onEvent: (event) => {
      if (event.kind === "status") {
        controller.abort(signal);
      }
    },
  });
}

describe("a result command prints one bare envelope", () => {
  test("stdout is one line: the envelope, with no event lines", async () => {
    const result = await cli().run(["greet", "--json"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout.split("\n")).toEqual([expect.any(String), ""]);
    expect(JSON.parse(result.stdout)).toEqual({
      formatVersion: 1,
      ok: true,
      commandId: "greet",
      exitCode: 0,
      result: { greeting: "hi" },
      diagnostics: [],
      nextActions: [],
    });
  });

  test("the handler's events still reach the event hook", async () => {
    const result = await cli().run(["greet", "--json"]);

    expect(result.events.map((event) => event.kind)).toEqual([
      "message",
      "step-started",
    ]);
  });

  test("the envelope's keys come in the promised order", async () => {
    const completed = await cli().run(["greet", "--json"]);
    const errored = await cli().run(["signed-in", "--json"]);

    expect(Object.keys(JSON.parse(completed.stdout))).toEqual([
      "formatVersion",
      "ok",
      "commandId",
      "exitCode",
      "result",
      "diagnostics",
      "nextActions",
    ]);
    expect(Object.keys(JSON.parse(errored.stdout))).toEqual([
      "formatVersion",
      "ok",
      "commandId",
      "exitCode",
      "error",
      "diagnostics",
      "nextActions",
    ]);
  });

  test("a failed need prints the bare errored envelope", async () => {
    const result = await cli().run(["signed-in", "--json"]);

    expect(result.exitCode).toBe(2);
    expect(stdoutLines(result)).toEqual([
      expect.objectContaining({
        formatVersion: 1,
        ok: false,
        commandId: "signedIn",
        exitCode: 2,
      }),
    ]);
  });

  test("a usage error on the command prints the bare errored envelope", async () => {
    const result = await cli().run(["greet", "--no-such-flag", "--json"]);

    expect(result.exitCode).toBe(2);
    expect(stdoutLines(result)).toEqual([
      expect.objectContaining({
        ok: false,
        exitCode: 2,
        error: expect.objectContaining({ code: "CLI.INVALID_ARGUMENTS" }),
      }),
    ]);
  });

  test("a malformed statement flag prints the bare errored envelope", async () => {
    const result = await cli().run(["probe", "--json", "--delete"]);

    expect(result.exitCode).toBe(2);
    expect(stdoutLines(result)).toEqual([
      expect.objectContaining({ ok: false, commandId: "probe", exitCode: 2 }),
    ]);
  });

  test.each([
    ["an unknown command", ["nope", "--json"], 2],
    ["a retired path", ["migration", "apply", "--json"], 2],
    ["an empty --config=", ["greet", "--config=", "--json"], 2],
  ])("%s prints a bare errored envelope", async (_name, argv, exitCode) => {
    const result = await cli().run(argv);

    expect(result.exitCode).toBe(exitCode);
    expect(stdoutLines(result)).toEqual([
      expect.objectContaining({ formatVersion: 1, ok: false, exitCode }),
    ]);
  });

  test("--version --json prints a bare envelope", async () => {
    const result = await cli().run(["--version", "--json"]);

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toEqual([
      {
        formatVersion: 1,
        ok: true,
        commandId: "version",
        exitCode: 0,
        result: { version: "0.0.0" },
        diagnostics: [],
        nextActions: [],
      },
    ]);
  });
});

describe("a command that streams", () => {
  test("starts with a start event and ends with the result event", async () => {
    const result = await cli().run(["deploy", "--json"]);

    expect(stdoutLines(result)).toEqual([
      { kind: "start", formatVersion: 1, commandId: "deploy", timestamp: T0 },
      {
        kind: "message",
        severity: "info",
        text: "deploying",
        commandId: "deploy",
        timestamp: T0,
      },
      {
        kind: "result",
        envelope: {
          formatVersion: 1,
          ok: true,
          commandId: "deploy",
          exitCode: 0,
          result: { url: "https://x" },
          diagnostics: [],
          nextActions: [],
        },
        commandId: "deploy",
        timestamp: T0,
      },
    ]);
  });

  test("a usage error on a streaming command is a stream too", async () => {
    const result = await cli().run(["deploy", "--no-such-flag", "--json"]);

    const lines = stdoutLines(result);
    expect(lines[0]).toMatchObject({ kind: "start", formatVersion: 1 });
    expect(lines.at(-1)).toMatchObject({
      kind: "result",
      envelope: { ok: false, exitCode: 2 },
    });
  });

  test.each([
    ["--quiet"],
    ["--log-level=error"],
    ["--verbose"],
  ])("%s does not filter the stream", async (flag) => {
    const result = await cli().run(["deploy", "--json", flag]);

    expect(stdoutLines(result)).toContainEqual(
      expect.objectContaining({ kind: "message", text: "deploying" }),
    );
  });

  test("--quiet still filters human output", async () => {
    const result = await cli().run(["deploy", "--quiet"]);

    expect(result.stderr).not.toContain("deploying");
  });

  test("a session command streams", async () => {
    const result = await runStopped(["session", "--json"]);

    const lines = stdoutLines(result);
    expect(lines[0]).toEqual({
      kind: "start",
      formatVersion: 1,
      commandId: "session",
      timestamp: T0,
    });
    expect(lines.at(-1)).toMatchObject({ kind: "result" });
  });

  test("a command that runs until stopped streams", async () => {
    const result = await runStopped(["dev", "--json"]);

    const lines = stdoutLines(result);
    expect(lines[0]).toMatchObject({ kind: "start", commandId: "dev" });
    expect(lines.at(-1)).toMatchObject({ kind: "result" });
  });
});

describe("the envelope's fields", () => {
  test("FORMAT_VERSION is 1", () => {
    expect(FORMAT_VERSION).toBe(1);
  });

  test.each([
    ["nothing"],
    ["nullish"],
  ])("a %s result becomes {}", async (command) => {
    const result = await cli().run([command, "--json"]);

    expect(result.envelope).toMatchObject({ ok: true, result: {} });
  });

  test("a child-status settlement's result is {}", async () => {
    const result = await cli().run(["converge", "--json"]);

    expect(result.envelope).toEqual({
      formatVersion: 1,
      ok: true,
      commandId: "converge",
      exitCode: 0,
      result: {},
      diagnostics: [],
      nextActions: [],
    });
  });

  test.each([
    ["a usage error", ["greet", "--no-such-flag", "--json"], 2],
    ["an unknown command", ["nope", "--json"], 2],
    ["a retired path", ["migration", "apply", "--json"], 2],
    ["a malformed statement flag", ["probe", "--json", "--delete"], 2],
    ["a failed need", ["signed-in", "--json"], 2],
  ])("on %s the errored envelope's exitCode is the process's", async (_name, argv, exitCode) => {
    const result = await cli().run(argv);

    expect(result.exitCode).toBe(exitCode);
    expect(result.envelope?.exitCode).toBe(exitCode);
  });
});

describe("signals", () => {
  test("a result command that returns ok after SIGINT settles aborted, 130", async () => {
    const result = await runStopped(["waits", "--json"]);

    expect(result.exitCode).toBe(130);
    expect(result.envelope).toMatchObject({
      ok: false,
      exitCode: 130,
      error: { code: "CLI.ABORTED" },
    });
  });

  test("and 143 for SIGTERM", async () => {
    const result = await runStopped(["waits", "--json"], "SIGTERM");

    expect(result.exitCode).toBe(143);
    expect(result.envelope).toMatchObject({ ok: false, exitCode: 143 });
  });

  test("its human output is the aborted error", async () => {
    const result = await runStopped(["waits"]);

    expect(result.exitCode).toBe(130);
    expect(result.stderr).toContain("CLI.ABORTED");
  });

  test("its Markdown output is the aborted error", async () => {
    const result = await runStopped(["waits", "--format", "markdown"]);

    expect(result.stdout).toContain("[error] CLI.ABORTED");
  });

  test("a command that runs until stopped settles ok with 130", async () => {
    const result = await runStopped(["dev", "--json"]);

    expect(result.exitCode).toBe(130);
    expect(result.envelope).toMatchObject({
      ok: true,
      exitCode: 130,
      result: { stopped: true },
    });
  });

  test("a command that runs until stopped and throws the abort settles ok", async () => {
    const result = await runStopped(["dev-throws", "--json"], "SIGTERM");

    expect(result.exitCode).toBe(143);
    expect(result.envelope).toMatchObject({
      ok: true,
      exitCode: 143,
      result: {},
    });
  });

  test("a session command that throws the abort settles ok", async () => {
    const result = await runStopped(["session", "--json"]);

    expect(result.exitCode).toBe(130);
    expect(result.envelope).toMatchObject({
      ok: true,
      exitCode: 130,
      result: {},
    });
  });

  test("a session command that throws the abort exits quietly in human mode", async () => {
    const result = await runStopped(["session"]);

    expect(result.exitCode).toBe(130);
    expect(result.stderr).not.toContain("CLI.ABORTED");
  });
});

describe("a server command takes no output format", () => {
  test.each([
    [["lsp", "--json"]],
    [["lsp", "--format", "json"]],
    [["lsp", "--format=markdown"]],
  ])("%j is a usage error on stderr", async (argv) => {
    const result = await cli().run(argv);

    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("CLI.INVALID_ARGUMENTS");
    expect(result.stderr).toContain("speaks its own protocol");
  });
});

describe("the test harness", () => {
  test("exposes the envelope of a bare run", async () => {
    const result = await cli().run(["greet", "--json"]);

    expect(result.envelope).toEqual<CompletedEnvelope>({
      formatVersion: 1,
      ok: true,
      commandId: "greet",
      exitCode: 0,
      result: { greeting: "hi" },
      diagnostics: [],
      nextActions: [],
    });
    expect(result.json).toEqual([result.envelope]);
  });

  test("exposes the envelope of a stream", async () => {
    const result = await cli().run(["deploy", "--json"]);

    expect(result.envelope).toMatchObject({ ok: true, commandId: "deploy" });
    expect(result.json).toHaveLength(3);
  });

  test("has no envelope for a human run", async () => {
    const result = await cli().run(["greet"]);

    expect(result.envelope).toBeUndefined();
  });

  test("a failing handler's envelope", async () => {
    const failing = defineCommand({
      help: { summary: "Fails" },
      handler: async () => notOk(new CliStructuredError("DEMO.BROKEN", "x")),
    });
    const result = await createTestCli({ commands: { failing } }).run([
      "failing",
      "--json",
    ]);

    expect(result.envelope).toMatchObject({
      ok: false,
      exitCode: 2,
      error: { code: "DEMO.BROKEN" },
    });
  });
});

describe("a failure after a signal", () => {
  function stoppedThen(
    fail: (signal: AbortSignal) => never | Promise<never>,
    declaration: "result" | "runsUntilStopped" | "session",
  ) {
    const handler = async (
      _args: unknown,
      ctx: {
        readonly signal: AbortSignal;
        report: (event: {
          kind: "status";
          subject: string;
          status: string;
        }) => void;
      },
    ) => {
      ctx.report({ kind: "status", subject: "x", status: "waiting" });
      await signalDone(ctx.signal);
      return fail(ctx.signal);
    };
    const failing =
      declaration === "session"
        ? defineSessionCommand({ help: { summary: "s" }, handler })
        : defineCommand({
            help: { summary: "r" },
            ...(declaration === "runsUntilStopped"
              ? { runsUntilStopped: true as const }
              : {}),
            handler,
          });
    return createTestCli({ commands: { failing }, now: EPOCH });
  }

  async function stop(
    cli: ReturnType<typeof stoppedThen>,
    signal: "SIGINT" | "SIGTERM",
  ) {
    const controller = new AbortController();
    return cli.run(["failing", "--json"], {
      abort: controller.signal,
      onEvent: (event) => {
        if (event.kind === "status") {
          controller.abort(signal);
        }
      },
    });
  }

  const structured = () => {
    throw new CliStructuredError("DEMO.SHUTDOWN", "Shutdown failed");
  };
  const plain = () => {
    throw new Error("socket closed");
  };

  test("a result command's structured error: CLI.ABORTED, 130, the error in diagnostics", async () => {
    const result = await stop(stoppedThen(structured, "result"), "SIGINT");

    expect(result.exitCode).toBe(130);
    expect(result.envelope).toMatchObject({
      ok: false,
      exitCode: 130,
      error: { code: "CLI.ABORTED" },
      diagnostics: [{ code: "DEMO.SHUTDOWN" }],
    });
  });

  test("a result command's plain throw: CLI.ABORTED, 143, an internal error in diagnostics", async () => {
    const result = await stop(stoppedThen(plain, "result"), "SIGTERM");

    expect(result.exitCode).toBe(143);
    expect(result.envelope).toMatchObject({
      ok: false,
      exitCode: 143,
      error: { code: "CLI.ABORTED" },
      diagnostics: [{ code: "CLI.INTERNAL_ERROR", summary: "socket closed" }],
    });
  });

  test("a result command's notOk: CLI.ABORTED, 130, the error in diagnostics", async () => {
    const returning = defineCommand({
      help: { summary: "Returns a failure after the signal" },
      handler: async (_args, ctx) => {
        ctx.report({ kind: "status", subject: "x", status: "waiting" });
        await signalDone(ctx.signal);
        return notOk(new CliStructuredError("DEMO.LATE", "Late failure"));
      },
    });
    const controller = new AbortController();
    const result = await createTestCli({
      commands: { failing: returning },
    }).run(["failing", "--json"], {
      abort: controller.signal,
      onEvent: () => controller.abort("SIGINT"),
    });

    expect(result.envelope).toMatchObject({
      ok: false,
      exitCode: 130,
      error: { code: "CLI.ABORTED" },
      diagnostics: [{ code: "DEMO.LATE" }],
    });
  });

  test.each([
    ["runsUntilStopped", "SIGTERM", 143],
    ["session", "SIGINT", 130],
  ] as const)("a %s command whose shutdown fails: its error, ok false, exit %s's code", async (declaration, signal, exitCode) => {
    const result = await stop(stoppedThen(structured, declaration), signal);

    expect(result.exitCode).toBe(exitCode);
    expect(result.envelope).toMatchObject({
      ok: false,
      exitCode,
      error: { code: "DEMO.SHUTDOWN" },
    });
  });

  test("a session whose shutdown throws a plain error: an internal error, exit 130", async () => {
    const result = await stop(stoppedThen(plain, "session"), "SIGINT");

    expect(result.exitCode).toBe(130);
    expect(result.envelope).toMatchObject({
      ok: false,
      exitCode: 130,
      error: { code: "CLI.INTERNAL_ERROR" },
    });
  });
});

describe("the envelope's exitCode is the process's", () => {
  test("for a child that fails", async () => {
    const result = await createTestCli({
      commands: { converge },
      spawnScript: () => ({ exitCode: 7, signal: null }),
    }).run(["converge", "--json"]);

    expect(result.exitCode).toBe(7);
    expect(result.envelope?.exitCode).toBe(7);
  });

  test("for a cancelled prompt", async () => {
    const asking = defineCommand({
      help: { summary: "Asks" },
      handler: async (_args, ctx) => {
        await ctx.prompt.confirm("Proceed?");
        return ok(ctx.present({ data: {} }, presenting({})));
      },
    });
    const result = await createTestCli({ commands: { asking } }).run(
      ["asking", "--json"],
      { isTty: { stdin: true, stdout: true }, stdin: "" },
    );

    expect(result.exitCode).toBe(3);
    expect(result.envelope?.exitCode).toBe(3);
  });

  test("for an internal error", async () => {
    const throwing = defineCommand({
      help: { summary: "Throws" },
      handler: async () => {
        throw new Error("kaboom");
      },
    });
    const result = await createTestCli({ commands: { throwing } }).run([
      "throwing",
      "--json",
    ]);

    expect(result.exitCode).toBe(1);
    expect(result.envelope?.exitCode).toBe(1);
  });

  test("for a declared code", async () => {
    const check = defineCommand({
      help: { summary: "Finds drift" },
      exitCodes: { 4: "drift" },
      handler: async (_args, ctx) =>
        ok(ctx.present({ data: {}, exitCode: 4 }, presenting({}))),
    });
    const result = await createTestCli({ commands: { check } }).run([
      "check",
      "--json",
    ]);

    expect(result.exitCode).toBe(4);
    expect(result.envelope?.exitCode).toBe(4);
  });
});

describe("reading a structured error", () => {
  test("CliStructuredError.toDiagnostic returns its diagnostic", () => {
    const error = new CliStructuredError("DEMO.BROKEN", "It broke", {
      why: "Always",
    });

    expect(error.toDiagnostic()).toEqual({
      code: "DEMO.BROKEN",
      severity: "error",
      summary: "It broke",
      why: "Always",
      nextActions: [],
    });
  });

  function foreign(fields: Record<string, unknown>) {
    return Object.assign(new Error("x"), {
      name: "CliStructuredError",
      code: "OTHER.COPY",
      severity: "error",
      nextActions: [],
      toEnvelope: () => ({
        ok: false,
        code: "OTHER.COPY",
        severity: "error",
        summary: "from toEnvelope",
        nextActions: [],
      }),
      ...fields,
    });
  }

  async function settle(error: unknown) {
    const thrower = defineCommand({
      help: { summary: "Throws another copy's error" },
      handler: async () => {
        throw error;
      },
    });
    return createTestCli({ commands: { thrower } }).run(["thrower", "--json"]);
  }

  test("settlement reads toDiagnostic when the error has it", async () => {
    const result = await settle(
      foreign({
        toDiagnostic: () => ({
          code: "OTHER.COPY",
          severity: "error",
          summary: "from toDiagnostic",
          nextActions: [],
        }),
      }),
    );

    expect(result.envelope).toMatchObject({
      error: { summary: "from toDiagnostic" },
    });
    expect(result.envelope).not.toHaveProperty("error.ok");
  });

  test("and falls back to toEnvelope for an older copy's error", async () => {
    const result = await settle(foreign({}));

    expect(result.envelope).toMatchObject({
      error: { summary: "from toEnvelope" },
    });
    expect(result.envelope).not.toHaveProperty("error.ok");
  });
});
