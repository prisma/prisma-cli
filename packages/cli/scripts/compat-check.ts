/**
 * The compatibility check of ADR 0008, run as `pnpm check:compat`:
 * compares what the current build of `prisma` promises scripts with what
 * the last release promised, and fails on a break that
 * `packages/cli/cli-breaks.json` does not record.
 *
 * The current side is the built `packages/prisma/dist/prisma.js`, so
 * build it first (`pnpm exec turbo run build --filter=prisma`). The
 * last release is the highest `prisma` under `latest` or `next`,
 * installed into a scratch folder.
 *
 *   --baseline <file>       compare against a saved side instead of npm
 *   --write-current <file>  save the current side, to use as a baseline
 *   --record <file>         read the record from another file
 *
 * Exit codes: 0 passes, 1 an unrecorded break, 2 the check could not run.
 */
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import {
  type BreakRecord,
  type CommandList,
  type CompatSide,
  compareCli,
  compatExitCode,
  highestRelease,
  type JsonSchema,
  parseBreakRecord,
  renderCompat,
} from "@repo/cli-conformance/cli-compat";

const run = promisify(execFile);

const CLI_DIR = fileURLToPath(new URL("..", import.meta.url));
const REPO_DIR = join(CLI_DIR, "..", "..");
const PRISMA_DIR = join(REPO_DIR, "packages", "prisma");
const SCRATCH_DIR = resolve(
  process.env.COMPAT_SCRATCH_DIR ?? join(REPO_DIR, "wip", "compat-check"),
);
const ENGINE_SCHEMA_FILES = [
  "envelope.schema.json",
  "stream-event.schema.json",
  "diagnostic.schema.json",
  "command-list.schema.json",
];

interface SavedSide extends CompatSide {
  readonly version: string;
}

class CheckCannotRun extends Error {}

/** pnpm runs the script in packages/cli; paths are as the caller typed them. */
function fromCaller(path: string | undefined): string | undefined {
  return path === undefined
    ? undefined
    : resolve(process.env.INIT_CWD ?? process.cwd(), path);
}

const argv = process.argv.slice(2);
const { values: args } = parseArgs({
  // `pnpm check:compat -- --baseline x` passes the `--` on.
  args: argv[0] === "--" ? argv.slice(1) : argv,
  options: {
    baseline: { type: "string" },
    "write-current": { type: "string" },
    record: { type: "string" },
  },
});

const options = {
  baseline: fromCaller(args.baseline),
  "write-current": fromCaller(args["write-current"]),
  record: fromCaller(args.record),
};

try {
  process.exitCode = await main();
} catch (error) {
  if (!(error instanceof CheckCannotRun)) throw error;
  process.stderr.write(`compat: ${error.message}\n`);
  process.exitCode = 2;
}

async function main(): Promise<number> {
  const record = readRecord(options.record ?? join(CLI_DIR, "cli-breaks.json"));
  mkdirSync(SCRATCH_DIR, { recursive: true });

  const current = await gatherSide(
    PRISMA_DIR,
    join(PRISMA_DIR, "dist", "prisma.js"),
  );
  if (current === undefined) {
    throw new CheckCannotRun(
      "the current build printed no command list for `prisma --help --json`. Build it first: pnpm exec turbo run build --filter=prisma",
    );
  }
  if (options["write-current"] !== undefined) {
    const saved: SavedSide = { version: "current", ...current };
    writeFileSync(
      options["write-current"],
      `${JSON.stringify(saved, null, 2)}\n`,
    );
    process.stdout.write(
      `compat: saved the current side to ${options["write-current"]}\n`,
    );
  }

  const last =
    options.baseline === undefined
      ? await lastRelease()
      : readBaseline(options.baseline);
  if (last.side === undefined) {
    process.stdout.write(
      `compat: prisma@${last.version} prints no command list for \`--help --json\` (it was released before @prisma/cli-engine 0.11.0), so there is nothing to compare. The check starts comparing from the first release that has one.\n`,
    );
    return 0;
  }

  const report = compareCli({
    old: last.side,
    new: current,
    record,
    lastRelease: last.version,
  });
  process.stdout.write(renderCompat(report));
  const code = compatExitCode(report);
  if (code !== 0) {
    process.stdout.write(
      "\nA script that relies on the last release would break. If the break is intended, add an entry to packages/cli/cli-breaks.json naming the command, the kind, the `at` shown above, and the reason (see docs/oss/release-automation.md).\n",
    );
  }
  return code;
}

function readRecord(path: string): BreakRecord {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    throw new CheckCannotRun(`could not read ${path}: ${String(error)}`);
  }
  const parsed = parseBreakRecord(value);
  if ("error" in parsed) {
    throw new CheckCannotRun(`${path} is not a valid record: ${parsed.error}`);
  }
  return parsed.record;
}

function readBaseline(path: string): {
  version: string;
  side: CompatSide | undefined;
} {
  const saved = JSON.parse(readFileSync(path, "utf8")) as SavedSide;
  return { version: saved.version, side: saved };
}

async function lastRelease(): Promise<{
  version: string;
  side: CompatSide | undefined;
}> {
  const { stdout } = await npm(["view", "prisma", "dist-tags", "--json"], {
    cwd: SCRATCH_DIR,
  });
  const version = highestRelease(JSON.parse(stdout) as Record<string, string>);
  if (version === undefined) {
    throw new CheckCannotRun("prisma has no version under latest or next");
  }
  const installDir = join(SCRATCH_DIR, "last-release");
  rmSync(installDir, { recursive: true, force: true });
  mkdirSync(installDir, { recursive: true });
  writeFileSync(
    join(installDir, "package.json"),
    `${JSON.stringify({ name: "compat-last-release", private: true, dependencies: { prisma: version } }, null, 2)}\n`,
  );
  await npm(["install", "--no-audit", "--no-fund", "--ignore-scripts"], {
    cwd: installDir,
    timeout: 10 * 60_000,
  });
  const packageDir = join(installDir, "node_modules", "prisma");
  const manifest = JSON.parse(
    readFileSync(join(packageDir, "package.json"), "utf8"),
  ) as { bin?: string | Record<string, string> };
  const bin =
    typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.prisma;
  if (bin === undefined) {
    throw new CheckCannotRun(`prisma@${version} declares no prisma bin`);
  }
  return {
    version,
    side: await gatherSide(packageDir, join(packageDir, bin)),
  };
}

/** Undefined when the bin prints no command list. */
async function gatherSide(
  packageDir: string,
  binPath: string,
): Promise<CompatSide | undefined> {
  const commandList = commandListFrom(await helpJson(binPath));
  if (commandList === undefined) return undefined;
  const require = createRequire(join(packageDir, "package.json"));
  const readSchema = (specifier: string): JsonSchema | undefined => {
    try {
      return JSON.parse(
        readFileSync(require.resolve(specifier), "utf8"),
      ) as JsonSchema;
    } catch {
      return undefined;
    }
  };
  const engineSchemas: Record<string, JsonSchema> = {};
  for (const file of ENGINE_SCHEMA_FILES) {
    const schema = readSchema(`@prisma/cli-engine/schemas/${file}`);
    if (schema !== undefined) engineSchemas[file] = schema;
  }
  const outputSchemas: Record<string, JsonSchema | undefined> = {};
  for (const command of commandList.commands) {
    if (command.outputSchema === undefined) continue;
    outputSchemas[command.outputSchema] = readSchema(command.outputSchema);
  }
  return { commandList, engineSchemas, outputSchemas };
}

async function helpJson(binPath: string): Promise<string> {
  const cwd = join(SCRATCH_DIR, "empty");
  mkdirSync(cwd, { recursive: true });
  try {
    const { stdout } = await run(
      process.execPath,
      [binPath, "--help", "--json"],
      {
        cwd,
        // The environment of a user with none of this repository's variables.
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          TMPDIR: process.env.TMPDIR,
        },
        timeout: 60_000,
        maxBuffer: 64 * 1024 * 1024,
      },
    );
    return stdout;
  } catch (error) {
    const stdout = (error as { stdout?: string }).stdout;
    if (typeof stdout === "string") return stdout;
    throw new CheckCannotRun(`could not run ${binPath}: ${String(error)}`);
  }
}

/** One envelope; or, from an engine that streamed, a `result` event. */
function commandListFrom(stdout: string): CommandList | undefined {
  const candidates = [stdout.trim(), ...stdout.trim().split("\n").reverse()];
  for (const text of candidates) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    const envelope = (parsed as { envelope?: unknown }).envelope ?? parsed;
    const result = (envelope as { result?: unknown } | null)?.result as
      | Partial<CommandList>
      | undefined;
    if (Array.isArray(result?.commands) && Array.isArray(result?.sharedFlags)) {
      return result as CommandList;
    }
  }
  return undefined;
}

function npm(
  args: readonly string[],
  options: { cwd: string; timeout?: number },
): Promise<{ stdout: string }> {
  return run("npm", [...args], {
    cwd: options.cwd,
    // corepack's npm shim walks up to the repository root, sees pnpm,
    // and refuses.
    env: { ...process.env, COREPACK_ENABLE_STRICT: "0" },
    timeout: options.timeout ?? 120_000,
    maxBuffer: 64 * 1024 * 1024,
  }).catch((error: unknown) => {
    throw new CheckCannotRun(`npm ${args.join(" ")} failed: ${String(error)}`);
  });
}
