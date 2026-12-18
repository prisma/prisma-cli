/**
 * What `pnpm check:compat` decides, with its npm, file and process work
 * passed in, so tests can drive every branch. compat-check.ts supplies
 * the real work.
 *
 * Exit codes: 0 passes, 1 an unrecorded break or removed error code, 2
 * the check could not run.
 */

import { parseArgs } from "node:util";
import {
  type BreakRecord,
  type CommandList,
  type CompatReport,
  type CompatSide,
  compareCli,
  compatExitCode,
  type JsonSchema,
  parseBreakRecord,
  type RecordedBreak,
  renderCompat,
} from "@repo/cli-conformance/cli-compat";
import Ajv2020 from "ajv/dist/2020";
import {
  compareErrorCodes,
  errorCodesExitCode,
  parseRemovedCodes,
  REMOVED_CODES_FILE,
  renderErrorCodes,
} from "./error-code-check";
import { compareVersions, splitVersion } from "./versions";

export const RECORD_FILE = "packages/cli/cli-breaks.json";

/** The first engine whose `--help --json` prints a command list. */
const FIRST_ENGINE_WITH_A_LIST = "0.11.0";

const ENGINE_SCHEMA_FILES = [
  "envelope.schema.json",
  "stream-event.schema.json",
  "diagnostic.schema.json",
  "command-list.schema.json",
] as const;

export class CheckCannotRun extends Error {}

export interface HelpRun {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}

/** An installed `prisma`: the current build, or a release. */
export interface PackageSource {
  /** The `@prisma/cli-engine` it resolves; undefined when none is found. */
  readonly engineVersion: string | undefined;
  runHelpJson(): Promise<HelpRun>;
  /** A JSON file by the specifier its package exports it under;
   *  undefined when it cannot be resolved or parsed. */
  readSchema(specifier: string): JsonSchema | undefined;
  /** The error codes in the published JavaScript of `prisma` and of the
   *  `@prisma/cli-engine` it resolves. */
  errorCodes(): ReadonlySet<string>;
}

export interface SavedSide extends CompatSide {
  readonly version: string;
  /** Absent in a side saved before codes were compared. */
  readonly errorCodes?: readonly string[];
}

/** The options as given on the command line. */
export interface CompatOptions {
  /** A saved side to compare with, in place of the last release. */
  readonly baseline?: string;
  /** Where to save the current side, to use as a baseline later. */
  readonly writeCurrent?: string;
  /** A record to read in place of the repository's. */
  readonly record?: string;
}

export interface CompatIo {
  readRecord(path: string | undefined): unknown;
  readRemovedCodes(): unknown;
  /** The version in the root package.json: the version being built. */
  rootVersion(): string;
  current(): PackageSource;
  baseline(path: string | undefined): SavedSide | undefined;
  publishedVersions(): Promise<readonly string[]>;
  installRelease(version: string): Promise<PackageSource>;
  writeCurrent(side: SavedSide, path: string | undefined): void;
  out(text: string): void;
  err(text: string): void;
}

export async function runCompatCheck(
  io: CompatIo,
  argv: readonly string[] = [],
): Promise<number> {
  try {
    return await compare(io, parseOptions(argv));
  } catch (error) {
    if (error instanceof CheckCannotRun) {
      io.err(`compat: the check could not run: ${error.message}\n`);
    } else {
      io.err(
        `compat: the check failed unexpectedly: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
      );
    }
    return 2;
  }
}

function parseOptions(argv: readonly string[]): CompatOptions {
  try {
    const { values } = parseArgs({
      // `pnpm check:compat -- --baseline x` passes the `--` on.
      args: argv[0] === "--" ? argv.slice(1) : [...argv],
      options: {
        baseline: { type: "string" },
        "write-current": { type: "string" },
        record: { type: "string" },
      },
    });
    return {
      baseline: values.baseline,
      writeCurrent: values["write-current"],
      record: values.record,
    };
  } catch (error) {
    throw new CheckCannotRun(
      `${error instanceof Error ? error.message : String(error)}\nOptions: --baseline <file>, --write-current <file>, --record <file>`,
    );
  }
}

async function compare(io: CompatIo, options: CompatOptions): Promise<number> {
  const parsed = parseBreakRecord(io.readRecord(options.record));
  if ("error" in parsed) {
    throw new CheckCannotRun(`${RECORD_FILE} is not valid: ${parsed.error}`);
  }
  const record = parsed.record;
  const removedCodes = parseRemovedCodes(io.readRemovedCodes());
  if ("error" in removedCodes) {
    throw new CheckCannotRun(
      `${REMOVED_CODES_FILE} is not valid: ${removedCodes.error}`,
    );
  }

  const currentSource = io.current();
  const current = await gatherSide(currentSource, "the current build", {
    outputSchemasMustRead: true,
  });
  const currentCodes = codesOf(currentSource, "the current build");
  io.writeCurrent(
    { version: io.rootVersion(), ...current, errorCodes: [...currentCodes] },
    options.writeCurrent,
  );

  const last = await lastSide(io, options.baseline);
  if (last === "nothing to compare") return 0;

  const report = compareCli({
    old: last.side,
    new: current,
    record,
    lastRelease: last.version,
  });
  io.out(renderCompat(report));
  io.out(renderRecordAdvice(report, record));

  if (last.errorCodes === undefined) {
    io.out(
      `error codes: the saved baseline holds no error codes, so they are not compared. Save it again with --write-current to compare them.\n`,
    );
    return compatExitCode(report);
  }
  const codes = compareErrorCodes({
    lastRelease: last.version,
    release: last.errorCodes,
    build: currentCodes,
    records: removedCodes.records,
  });
  io.out(renderErrorCodes(codes));
  return Math.max(compatExitCode(report), errorCodesExitCode(codes));
}

/** No codes at all means they could not be read, not that none exist. */
function codesOf(source: PackageSource, name: string): ReadonlySet<string> {
  const codes = source.errorCodes();
  if (codes.size === 0) {
    throw new CheckCannotRun(
      `found no error codes in the published JavaScript of ${name}`,
    );
  }
  return codes;
}

async function lastSide(
  io: CompatIo,
  baselinePath: string | undefined,
): Promise<
  | {
      version: string;
      side: CompatSide;
      errorCodes: ReadonlySet<string> | undefined;
    }
  | "nothing to compare"
> {
  const saved = io.baseline(baselinePath);
  if (saved !== undefined) {
    return {
      version: saved.version,
      side: saved,
      errorCodes:
        saved.errorCodes === undefined ? undefined : new Set(saved.errorCodes),
    };
  }

  const ceiling = io.rootVersion();
  const version = lastReleaseOf(await io.publishedVersions(), ceiling);
  if (version === undefined) {
    throw new CheckCannotRun(`no release of prisma is at or below ${ceiling}`);
  }
  const release = await io.installRelease(version);
  if (release.engineVersion === undefined) {
    throw new CheckCannotRun(
      `prisma@${version} resolves no @prisma/cli-engine`,
    );
  }
  if (compareVersions(release.engineVersion, FIRST_ENGINE_WITH_A_LIST) < 0) {
    io.out(
      `compat: prisma@${version} uses @prisma/cli-engine ${release.engineVersion}, which prints no command list, so there is nothing to compare. The check compares from the first release with engine ${FIRST_ENGINE_WITH_A_LIST} or later.\n`,
    );
    return "nothing to compare";
  }
  return {
    version,
    side: await gatherSide(release, `prisma@${version}`, {
      outputSchemasMustRead: false,
    }),
    errorCodes: codesOf(release, `prisma@${version}`),
  };
}

/**
 * The command list and schemas a `prisma` promises. Anything a
 * contributor could not record as a break stops the check: no list, a
 * list that does not match the engine's schema, an engine schema that
 * cannot be read, or a result schema the current build cannot read.
 */
async function gatherSide(
  source: PackageSource,
  name: string,
  options: { readonly outputSchemasMustRead: boolean },
): Promise<CompatSide> {
  const list = listFromHelp(await source.runHelpJson(), name);
  const engineSchemas = readEngineSchemas(source, name);
  const problems = schemaProblems(
    list,
    engineSchemas["command-list.schema.json"] as JsonSchema,
  );
  if (problems.length > 0) {
    throw new CheckCannotRun(
      `the command list ${name} printed does not match its command-list.schema.json:\n${problems.slice(0, 20).join("\n")}`,
    );
  }
  const commandList = list as CommandList;
  return {
    commandList,
    engineSchemas,
    outputSchemas: readOutputSchemas(source, name, commandList, options),
  };
}

function schemaProblems(value: unknown, schema: JsonSchema): string[] {
  const validate = new Ajv2020({ strict: false, allErrors: true }).compile(
    schema,
  );
  if (validate(value)) return [];
  return (validate.errors ?? []).map(
    (error) => `${error.instancePath || "/"}: ${error.message ?? "invalid"}`,
  );
}

function listFromHelp(help: HelpRun, name: string): unknown {
  const list = help.timedOut ? undefined : commandListFrom(help.stdout);
  if (list !== undefined) return list;
  const how = help.timedOut
    ? "timed out"
    : `exited ${help.exitCode ?? "on a signal"}`;
  const stderr = help.stderr.trim();
  throw new CheckCannotRun(
    `${name} printed no command list for \`prisma --help --json\` (it ${how}).${stderr === "" ? "" : `\n${stderr}`}`,
  );
}

function readEngineSchemas(
  source: PackageSource,
  name: string,
): Record<string, JsonSchema> {
  const engineSchemas: Record<string, JsonSchema> = {};
  for (const file of ENGINE_SCHEMA_FILES) {
    const schema = source.readSchema(`@prisma/cli-engine/schemas/${file}`);
    if (schema === undefined) {
      throw new CheckCannotRun(
        `could not read @prisma/cli-engine/schemas/${file} from ${name}`,
      );
    }
    engineSchemas[file] = schema;
  }
  return engineSchemas;
}

function readOutputSchemas(
  source: PackageSource,
  name: string,
  commandList: CommandList,
  options: { readonly outputSchemasMustRead: boolean },
): Record<string, JsonSchema | undefined> {
  const outputSchemas: Record<string, JsonSchema | undefined> = {};
  for (const command of commandList.commands) {
    if (command.outputSchema === undefined) continue;
    const schema = source.readSchema(command.outputSchema);
    if (schema === undefined && options.outputSchemasMustRead) {
      throw new CheckCannotRun(
        `${command.commandPath} declares the result schema ${command.outputSchema}, which ${name} cannot read`,
      );
    }
    outputSchemas[command.outputSchema] = schema;
  }
  return outputSchemas;
}

/** The `result` of the envelope; or, from an engine that streamed, of
 *  the `result` event. Undefined when there is no command list. */
export function commandListFrom(stdout: string): unknown {
  const trimmed = stdout.trim();
  const candidates = [trimmed, ...trimmed.split("\n").reverse()];
  for (const text of candidates) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    if (typeof parsed !== "object" || parsed === null) continue;
    const envelope = (parsed as { envelope?: unknown }).envelope ?? parsed;
    const result = (envelope as { result?: unknown }).result;
    if (
      typeof result === "object" &&
      result !== null &&
      Array.isArray((result as { commands?: unknown }).commands)
    ) {
      return result;
    }
  }
  return undefined;
}

function renderRecordAdvice(report: CompatReport, record: BreakRecord): string {
  const lines: string[] = [];
  if (report.recordIsStale && record.breaks.length > 0) {
    lines.push(
      `${RECORD_FILE} records breaks against ${record.lastRelease}, but the last release is ${report.lastRelease}, so none of its entries apply. Set "lastRelease" to "${report.lastRelease}", remove the entries, and record again any break that is still unreleased.`,
    );
  } else {
    for (const entry of report.removableEntries) {
      const where = entry.at === undefined ? "" : ` ${entry.at}`;
      lines.push(
        `- removable from ${RECORD_FILE}: ${entry.subject}${where} [${entry.kind}]: no current break matches it. Keep it if it was recorded ahead of a change not yet pinned; its reason: ${entry.reason}`,
      );
    }
  }
  const unrecorded = report.findings.filter(
    (f) => f.status === "breaking" || f.status === "needs-manual-check",
  );
  if (unrecorded.length > 0) {
    lines.push(
      "",
      `A script that relies on ${report.lastRelease} would break. If that is intended, add these entries to "breaks" in ${RECORD_FILE}, with "lastRelease": "${report.lastRelease}", and say why in each "reason" (see docs/oss/release-automation.md):`,
      JSON.stringify(
        unrecorded.map(
          (f): RecordedBreak => ({
            subject: f.subject,
            kind: f.kind,
            ...(f.at === undefined ? {} : { at: f.at }),
            ...(f.old === undefined ? {} : { old: f.old }),
            ...(f.new === undefined ? {} : { new: f.new }),
            reason: "",
          }),
        ),
        null,
        2,
      ),
    );
  }
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

/**
 * The newest published release at or below the version being built. On
 * a release pull request the built version is not published yet, so
 * this is the release before it. Dev and integration builds are not
 * releases.
 */
export function lastReleaseOf(
  versions: readonly string[],
  ceiling: string,
): string | undefined {
  return versions
    .filter((v) => isRelease(v) && compareVersions(v, ceiling) <= 0)
    .sort(compareVersions)
    .at(-1);
}

const NOT_RELEASES = new Set(["dev", "integration"]);
const SEPARATORS = /[.-]/;

function isRelease(version: string): boolean {
  const [, pre] = splitVersion(version);
  return (
    pre === undefined ||
    !pre.split(SEPARATORS).some((part) => NOT_RELEASES.has(part))
  );
}

export async function withRetries<T>(
  attempt: () => Promise<T>,
  options: {
    readonly attempts?: number;
    readonly sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<T> {
  const attempts = options.attempts ?? 3;
  const sleep =
    options.sleep ??
    ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const tryFrom = async (tried: number): Promise<T> => {
    try {
      return await attempt();
    } catch (error) {
      if (tried >= attempts) throw error;
      await sleep(2000 * tried);
      return tryFrom(tried + 1);
    }
  };
  return tryFrom(1);
}
