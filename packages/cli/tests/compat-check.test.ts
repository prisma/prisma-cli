/**
 * The compatibility check's script, with its npm and process work faked:
 * which release it compares with, when there is nothing to compare, when
 * it cannot run, and its exit codes. The command list is the real one,
 * printed in process by the shell.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import {
  commandListSchema,
  diagnosticSchema,
  envelopeSchema,
  streamEventSchema,
} from "@prisma/cli-engine/schemas";
import {
  type CommandList,
  compareCli,
  type JsonSchema,
} from "@repo/cli-conformance/cli-compat";
import { beforeAll, describe, expect, test } from "vitest";
import {
  CheckCannotRun,
  type CompatIo,
  commandListFrom,
  type HelpRun,
  lastReleaseOf,
  type PackageSource,
  runCompatCheck,
  type SavedSide,
  withRetries,
} from "../scripts/compat-check-core";
import { main } from "../src/main";
import type { HostProcess } from "../src/runtime";

const ENGINE: Record<string, JsonSchema> = {
  "envelope.schema.json": envelopeSchema as JsonSchema,
  "stream-event.schema.json": streamEventSchema as JsonSchema,
  "diagnostic.schema.json": diagnosticSchema as JsonSchema,
  "command-list.schema.json": commandListSchema as JsonSchema,
};

let realList: CommandList;
let realStdout: string;

beforeAll(async () => {
  let stdout = "";
  const proc = {
    argv: ["node", "prisma", "--help", "--json"],
    version: "v24.11.0",
    versions: { node: "24.11.0" },
    platform: "linux",
    arch: "x64",
    env: { PRISMA_DISABLE_TELEMETRY: "1" },
    cwd: () => "/nonexistent/compat-check",
    stdout: {
      write(text: string) {
        stdout += text;
      },
    },
    stderr: { write() {} },
    stdin: { async *[Symbol.asyncIterator]() {} },
    on() {
      return proc;
    },
    off() {
      return proc;
    },
    exit() {},
  } as unknown as HostProcess;
  await main(proc);
  realStdout = stdout;
  const list = commandListFrom(stdout);
  if (list === undefined) throw new Error(`no command list in: ${stdout}`);
  realList = list as CommandList;
});

const SCHEMA_PACKAGE_PREFIX = /^(@prisma\/cli|prisma)\//;

const resolveProductSchema = createRequire(
  path.resolve(import.meta.dirname, "../package.json"),
).resolve;

/** Each command's result schema, as the built package publishes it:
 *  `<package>/cli/<file>` is `dist/cli/<file>` here, and a product's
 *  schema is a file in that product's package. */
function builtOutputSchemas(list: CommandList): Record<string, JsonSchema> {
  const schemas: Record<string, JsonSchema> = {};
  for (const command of list.commands) {
    if (command.outputSchema === undefined) continue;
    const file = SCHEMA_PACKAGE_PREFIX.test(command.outputSchema)
      ? path.resolve(
          import.meta.dirname,
          "../dist",
          command.outputSchema.replace(SCHEMA_PACKAGE_PREFIX, ""),
        )
      : resolveProductSchema(command.outputSchema);
    schemas[command.outputSchema] = JSON.parse(readFileSync(file, "utf8"));
  }
  return schemas;
}

function envelopeOf(list: unknown): string {
  return `${JSON.stringify({
    formatVersion: 1,
    ok: true,
    commandId: "help",
    exitCode: 0,
    result: list,
    diagnostics: [],
    nextActions: [],
  })}\n`;
}

function source(
  list: unknown,
  overrides: {
    engineVersion?: string;
    engine?: Record<string, JsonSchema>;
    outputs?: Record<string, JsonSchema>;
    help?: HelpRun;
    errorCodes?: readonly string[];
  } = {},
): PackageSource {
  const engine = overrides.engine ?? ENGINE;
  return {
    engineVersion: overrides.engineVersion ?? "0.11.0",
    errorCodes: () => new Set(overrides.errorCodes ?? ["AUTH.X"]),
    runHelpJson: () =>
      Promise.resolve(
        overrides.help ?? {
          exitCode: 0,
          stdout: envelopeOf(list),
          stderr: "",
          timedOut: false,
        },
      ),
    readSchema: (specifier) => {
      const prefix = "@prisma/cli-engine/schemas/";
      return specifier.startsWith(prefix)
        ? engine[specifier.slice(prefix.length)]
        : (overrides.outputs ?? builtOutputSchemas(realList))[specifier];
    },
  };
}

interface FakeIo extends CompatIo {
  readonly stdout: string[];
  readonly stderr: string[];
  readonly installed: string[];
}

function io(
  overrides: Partial<CompatIo> & { old?: PackageSource } = {},
): FakeIo {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const installed: string[] = [];
  return {
    stdout,
    stderr,
    installed,
    readRecord: () => ({ lastRelease: "8.0.0-rc.50", breaks: [] }),
    readRemovedCodes: () => [],
    rootVersion: () => "8.0.0-rc.50",
    current: () => source(realList),
    baseline: () => undefined,
    publishedVersions: () =>
      Promise.resolve(["8.0.0-rc.49", "8.0.0-rc.50", "8.0.0-rc.50-dev.3"]),
    installRelease: (version) => {
      installed.push(version);
      return Promise.resolve(overrides.old ?? source(realList));
    },
    writeCurrent: () => {},
    out: (text) => stdout.push(text),
    err: (text) => stderr.push(text),
    ...overrides,
  };
}

function withCommand(list: CommandList, path: string): CommandList {
  const first = list.commands[0];
  if (first === undefined) throw new Error("empty list");
  return {
    ...list,
    commands: [
      ...list.commands,
      { ...first, commandPath: path, commandId: path.replace(/ /g, ".") },
    ],
  };
}

describe("the current build compared with itself", () => {
  test("lists commands, and finds no change", () => {
    expect(realList.commands.length).toBeGreaterThan(50);
    const side = {
      commandList: realList,
      engineSchemas: ENGINE,
      outputSchemas: builtOutputSchemas(realList),
    };
    expect(Object.keys(side.outputSchemas).length).toBeGreaterThan(50);
    const report = compareCli({
      old: side,
      new: side,
      record: { lastRelease: "x", breaks: [] },
      lastRelease: "x",
    });
    expect(report.findings).toEqual([]);
  });

  test("passes through the script", async () => {
    const fake = io();
    expect(await runCompatCheck(fake)).toBe(0);
    expect(fake.installed).toEqual(["8.0.0-rc.50"]);
    expect(fake.stdout.join("")).toContain("0 breaking");
  });
});

describe("exit codes", () => {
  test("an unrecorded break exits 1 and shows the entry that would record it", async () => {
    const fake = io({ old: source(withCommand(realList, "gone thing")) });
    expect(await runCompatCheck(fake)).toBe(1);
    const text = fake.stdout.join("");
    expect(text).toContain("gone thing");
    expect(text).toContain('"subject": "gone thing"');
  });

  test("a recorded break exits 0", async () => {
    const fake = io({
      old: source(withCommand(realList, "gone thing")),
      readRecord: () => ({
        lastRelease: "8.0.0-rc.50",
        breaks: [
          { subject: "gone thing", kind: "command-removed", reason: "test" },
        ],
      }),
    });
    expect(await runCompatCheck(fake)).toBe(0);
  });

  test("an entry no break matches passes, and its advice keeps the reason it was recorded for", async () => {
    const fake = io({
      readRecord: () => ({
        lastRelease: "8.0.0-rc.50",
        breaks: [
          {
            subject: "dev",
            kind: "maturity-lowered",
            old: "ga",
            new: "preview",
            reason: "recorded ahead of the Composer pin",
          },
        ],
      }),
    });
    expect(await runCompatCheck(fake)).toBe(0);
    expect(fake.stdout.join("")).toContain(
      "removable from packages/cli/cli-breaks.json: dev [maturity-lowered]: no current break matches it. Keep it if it was recorded ahead of a change not yet pinned; its reason: recorded ahead of the Composer pin",
    );
  });

  test("an invalid record exits 2", async () => {
    const fake = io({ readRecord: () => ({ since: "8.0.0", breaks: [] }) });
    expect(await runCompatCheck(fake)).toBe(2);
    expect(fake.stderr.join("")).toContain("lastRelease");
  });

  test("an unexpected error exits 2, not 1", async () => {
    const fake = io({
      installRelease: () => Promise.reject(new Error("disk full")),
    });
    expect(await runCompatCheck(fake)).toBe(2);
    expect(fake.stderr.join("")).toContain("disk full");
  });

  test("an unreachable registry exits 2 and says so", async () => {
    const fake = io({
      publishedVersions: () =>
        Promise.reject(new CheckCannotRun("could not reach the npm registry")),
    });
    expect(await runCompatCheck(fake)).toBe(2);
    expect(fake.stderr.join("")).toContain("npm registry");
  });
});

describe("the repository's record", () => {
  const COMPOSER_PREVIEW = [
    "dev",
    "dev url",
    "dev stop",
    "deploy list",
    "emulator list",
  ];

  test("covers exactly the five Composer commands a Composer release lowers to Preview", async () => {
    const record = JSON.parse(
      readFileSync(
        path.resolve(import.meta.dirname, "../cli-breaks.json"),
        "utf8",
      ),
    ) as { breaks: { subject: string }[] };
    const entries = record.breaks.filter((entry) =>
      COMPOSER_PREVIEW.includes(entry.subject),
    );
    expect(
      entries,
      "once a release replaces these entries, delete this test with them",
    ).toHaveLength(COMPOSER_PREVIEW.length);
    const withLevels = (maturity: "ga" | "preview"): CommandList => ({
      ...realList,
      commands: realList.commands.map((command) =>
        COMPOSER_PREVIEW.includes(command.commandPath)
          ? { ...command, maturity }
          : command,
      ),
    });
    const fake = io({
      old: source(withLevels("ga")),
      current: () => source(withLevels("preview")),
      readRecord: () => ({ lastRelease: "8.0.0-rc.50", breaks: entries }),
    });
    expect(await runCompatCheck(fake)).toBe(0);
    expect(fake.stdout.join("")).not.toContain("removable from");
  });
});

describe("command-line options", () => {
  test.each([
    ["an unknown option", ["--basline", "x"]],
    ["an option with no value", ["--baseline"]],
  ])("%s exits 2", async (_name, argv) => {
    const fake = io();
    expect(await runCompatCheck(fake, argv)).toBe(2);
    expect(fake.stderr.join("")).toContain("could not run");
  });

  test("a leading -- is passed over", async () => {
    expect(await runCompatCheck(io(), ["--"])).toBe(0);
  });
});

describe("nothing to compare", () => {
  test("a release with an engine older than 0.11.0 passes", async () => {
    const fake = io({
      old: source(undefined, {
        engineVersion: "0.10.4",
        help: {
          exitCode: 0,
          stdout: "usage text",
          stderr: "",
          timedOut: false,
        },
      }),
    });
    expect(await runCompatCheck(fake)).toBe(0);
    expect(fake.stdout.join("")).toContain("nothing to compare");
  });

  test.each([
    ["crashes", { exitCode: 1, stdout: "", stderr: "boom", timedOut: false }],
    ["times out", { exitCode: null, stdout: "", stderr: "", timedOut: true }],
    [
      "prints no list",
      { exitCode: 0, stdout: "{}", stderr: "", timedOut: false },
    ],
  ])("a release with engine 0.11.0 whose help %s cannot run", async (_name, help) => {
    const fake = io({ old: source(undefined, { help }) });
    expect(await runCompatCheck(fake)).toBe(2);
  });
});

describe("what stops the check", () => {
  test("a current list that does not match command-list.schema.json", async () => {
    const [first, ...rest] = realList.commands;
    const { kind: _dropped, ...withoutKind } = first ?? ({} as never);
    const broken = { ...realList, commands: [withoutKind, ...rest] };
    const fake = io({ current: () => source(broken) });
    expect(await runCompatCheck(fake)).toBe(2);
    expect(fake.stderr.join("")).toContain("command-list.schema.json");
  });

  test("a result schema the current build cannot read", async () => {
    const first = realList.commands[0];
    if (first === undefined) throw new Error("empty list");
    const declaring = {
      ...realList,
      commands: [
        { ...first, outputSchema: "@prisma/x/cli/x-output.schema.json" },
        ...realList.commands.slice(1),
      ],
    };
    const fake = io({ current: () => source(declaring) });
    expect(await runCompatCheck(fake)).toBe(2);
    expect(fake.stderr.join("")).toContain("x-output.schema.json");
  });

  test("an engine schema the last release cannot read", async () => {
    const { "diagnostic.schema.json": _gone, ...partial } = ENGINE;
    const fake = io({ old: source(realList, { engine: partial }) });
    expect(await runCompatCheck(fake)).toBe(2);
    expect(fake.stderr.join("")).toContain("diagnostic.schema.json");
  });
});

describe("a saved baseline", () => {
  test("is compared without installing anything", async () => {
    const saved: SavedSide = {
      version: "8.0.0-rc.50",
      commandList: withCommand(realList, "gone thing"),
      engineSchemas: ENGINE,
      outputSchemas: builtOutputSchemas(realList),
    };
    const fake = io({ baseline: () => saved });
    expect(await runCompatCheck(fake)).toBe(1);
    expect(fake.installed).toEqual([]);
    // The one break is the command the saved side had; the result
    // schemas match.
    expect(fake.stdout.join("")).toContain("1 breaking, 0 to check by hand");
  });
});

describe("error codes", () => {
  const gone = () => ({
    old: source(realList, { errorCodes: ["AUTH.X", "AUTH.GONE"] }),
  });

  test("a code that is gone and unrecorded exits 1 and shows the record that would cover it", async () => {
    const fake = io(gone());
    expect(await runCompatCheck(fake)).toBe(1);
    const text = fake.stdout.join("");
    expect(text).toContain("0 breaking");
    expect(text).toContain("AUTH.GONE");
    expect(text).toContain('"code": "AUTH.GONE"');
  });

  test("a recorded removal exits 0", async () => {
    const fake = io({
      ...gone(),
      readRemovedCodes: () => [
        {
          code: "AUTH.GONE",
          lastRelease: "8.0.0-rc.50",
          replacedBy: [],
          reason: "test",
        },
      ],
    });
    expect(await runCompatCheck(fake)).toBe(0);
    expect(fake.stdout.join("")).toContain("recorded: AUTH.GONE");
  });

  test("a break and a removed code both fail", async () => {
    const fake = io({
      old: source(withCommand(realList, "gone thing"), {
        errorCodes: ["AUTH.X", "AUTH.GONE"],
      }),
    });
    expect(await runCompatCheck(fake)).toBe(1);
    const text = fake.stdout.join("");
    expect(text).toContain('"subject": "gone thing"');
    expect(text).toContain('"code": "AUTH.GONE"');
  });

  test("an invalid record exits 2", async () => {
    const fake = io({ readRemovedCodes: () => ({ codes: [] }) });
    expect(await runCompatCheck(fake)).toBe(2);
    expect(fake.stderr.join("")).toContain("removed-error-codes.json");
  });

  test("a record whose lastRelease is not a version fails the check, so it cannot pass over a removal", async () => {
    const fake = io({
      ...gone(),
      readRemovedCodes: () => [
        {
          code: "AUTH.OTHER",
          lastRelease: " ",
          replacedBy: [],
          reason: "test",
        },
      ],
    });
    expect(await runCompatCheck(fake)).toBe(2);
    expect(fake.stderr.join("")).toContain('"lastRelease"');
  });

  test("a side with no codes at all cannot run, because reading them failed", async () => {
    const fake = io({ old: source(realList, { errorCodes: [] }) });
    expect(await runCompatCheck(fake)).toBe(2);
    expect(fake.stderr.join("")).toContain("no error codes");
  });

  test("a saved baseline from before codes were saved skips them and says so", async () => {
    const saved: SavedSide = {
      version: "8.0.0-rc.50",
      commandList: realList,
      engineSchemas: ENGINE,
      outputSchemas: builtOutputSchemas(realList),
    };
    const fake = io({ baseline: () => saved });
    expect(await runCompatCheck(fake)).toBe(0);
    expect(fake.stdout.join("")).toContain("holds no error codes");
  });

  test("a saved baseline's codes are compared", async () => {
    const saved: SavedSide = {
      version: "8.0.0-rc.50",
      commandList: realList,
      engineSchemas: ENGINE,
      outputSchemas: builtOutputSchemas(realList),
      errorCodes: ["AUTH.X", "AUTH.GONE"],
    };
    const fake = io({ baseline: () => saved });
    expect(await runCompatCheck(fake)).toBe(1);
  });

  test("the current side is saved with its codes", async () => {
    let written: SavedSide | undefined;
    const fake = io({
      writeCurrent: (side) => {
        written = side;
      },
    });
    await runCompatCheck(fake);
    expect(written?.errorCodes).toEqual(["AUTH.X"]);
  });
});

describe("lastReleaseOf", () => {
  const published = [
    "7.10.1",
    "7.10.0-integration-fix-prisma-publish-token.1",
    "8.0.0-rc.9",
    "8.0.0-rc.10",
    "8.0.0-rc.36-dev.202",
    "8.0.0-rc.43",
    "8.0.0-rc.44",
  ];

  test("is the newest release at or below the version being built", () => {
    expect(lastReleaseOf(published, "8.0.0-rc.43")).toBe("8.0.0-rc.43");
    expect(lastReleaseOf(published, "8.0.0-rc.42")).toBe("8.0.0-rc.10");
  });

  test("on a release pull request, is the release before it", () => {
    expect(lastReleaseOf(published, "8.0.0-rc.45")).toBe("8.0.0-rc.44");
  });

  test("skips dev and integration builds", () => {
    expect(lastReleaseOf(published, "8.0.0-rc.36")).toBe("8.0.0-rc.10");
    expect(lastReleaseOf(["7.10.0-integration-x.1"], "8.0.0")).toBeUndefined();
  });

  test("puts a release above its release candidates", () => {
    expect(lastReleaseOf(["8.0.0-rc.9", "8.0.0"], "8.0.0")).toBe("8.0.0");
    expect(lastReleaseOf(["8.0.0-rc.9", "8.0.0"], "8.0.1")).toBe("8.0.0");
  });
});

describe("commandListFrom", () => {
  test("reads the envelope the shell prints", () => {
    expect(commandListFrom(realStdout)).toBeDefined();
  });

  test("reads a streamed result event", () => {
    const envelope = JSON.parse(envelopeOf({ commands: [], sharedFlags: [] }));
    const stream = [
      JSON.stringify({ kind: "start", commandId: "help", timestamp: "t" }),
      JSON.stringify({
        kind: "result",
        commandId: "help",
        timestamp: "t",
        envelope,
      }),
    ].join("\n");
    expect(commandListFrom(stream)).toEqual({ commands: [], sharedFlags: [] });
  });

  test("finds nothing in help text", () => {
    expect(commandListFrom("Usage: prisma <command>")).toBeUndefined();
  });
});

describe("withRetries", () => {
  test("tries three times, then gives up", async () => {
    let calls = 0;
    await expect(
      withRetries(
        () => {
          calls += 1;
          return Promise.reject(new Error("ECONNRESET"));
        },
        { sleep: () => Promise.resolve() },
      ),
    ).rejects.toThrow("ECONNRESET");
    expect(calls).toBe(3);
  });

  test("returns the first success", async () => {
    let calls = 0;
    const result = await withRetries(
      () => {
        calls += 1;
        return calls < 2
          ? Promise.reject(new Error("x"))
          : Promise.resolve("ok");
      },
      { sleep: () => Promise.resolve() },
    );
    expect(result).toBe("ok");
  });
});
