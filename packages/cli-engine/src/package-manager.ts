import { detect } from "package-manager-detector/detect";
import type { CliStructuredError, Result } from "./protocol";

/** The package managers the engine knows how to drive. */
export type PackageManagerId = "npm" | "pnpm" | "yarn" | "bun" | "deno";

/**
 * ctx.packages: what a command declaring `installsPackages` may do to
 * the user's project. Both operations resolve — a manager that failed
 * is a value, not a throw — except under cancellation, which throws the
 * abort reason so the run settles the way Ctrl-C settles everywhere
 * else. Neither may be called while the other is still running.
 *
 * Success carries nothing back: the command lines stay with the engine,
 * which announces each, streams the manager's output under it, and puts
 * the redacted spelling on a failure's next actions.
 */
export interface PackageOperations {
  /**
   * Adds dependencies to the project. A specifier `name@<full semver
   * version>`, prereleases included, is saved at exactly that version in
   * package.json and the lockfile; ranges, tags, aliases and `v` or `=`
   * prefixes are saved as the manager saves them. One install may run
   * several manager commands in order, so a failure after the first can
   * leave the project already changed; its next actions list the
   * commands left to run.
   */
  install(request: {
    /** Specifiers as the user would type them, e.g. "prisma@latest". */
    readonly packages: readonly string[];
    readonly dev?: boolean;
    /** Defaults to ctx.cwd. */
    readonly cwd?: string;
    /** Overrides detection, so a caller can retry with another manager. */
    readonly manager?: PackageManagerId;
  }): Promise<Result<void, CliStructuredError>>;

  /** Runs a package's bin once, without adding a dependency. */
  run(request: {
    /** The package whose bin to execute, e.g. "skills". */
    readonly package: string;
    readonly args: readonly string[];
    /** Defaults to ctx.cwd. */
    readonly cwd?: string;
    /** Overrides detection, so a caller can retry with another manager. */
    readonly manager?: PackageManagerId;
  }): Promise<Result<void, CliStructuredError>>;
}

/**
 * One package-manager invocation: the pieces needed to spawn it, plus
 * the same invocation as one shell-quoted line, which is redacted before
 * anything shows it.
 */
export interface PackageManagerCommand {
  readonly file: string;
  readonly args: readonly string[];
  readonly line: string;
}

/** The invocations one operation runs, in order. */
export type PackageManagerCommands = readonly [
  PackageManagerCommand,
  ...PackageManagerCommand[],
];

/** One package-manager execution, handed to the host to spawn. */
export interface PackageManagerRunRequest {
  readonly file: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly signal: AbortSignal;
  /** Called with each chunk as the child writes it, so the engine can
   *  emit `output` events while the operation runs. */
  readonly onOutput: (channel: "data" | "diagnostic", chunk: string) => void;
}

/** What the child produced: its exit code — non-zero covers a manager
 *  that failed and an executable that was not there — and its stderr,
 *  bounded to the last 64 KiB. */
export interface PackageManagerRunResult {
  readonly exitCode: number;
  readonly stderr: string;
}

/** Spawns a package manager on the engine's behalf. A manager that
 *  fails is a resolved result, never a rejection. */
export type PackageManagerRunner = (
  request: PackageManagerRunRequest,
) => Promise<PackageManagerRunResult>;

const MANAGERS: ReadonlySet<string> = new Set<PackageManagerId>([
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "deno",
]);

function isManager(name: string): name is PackageManagerId {
  return MANAGERS.has(name);
}

/**
 * The manager that invoked this process, read from the environment the
 * host handed the engine. package-manager-detector's own getUserAgent
 * reads process.env directly, which the engine may not do; this is the
 * same parse over Runtime.env.
 */
function invokingManager(
  env: Readonly<Record<string, string | undefined>>,
): PackageManagerId | undefined {
  const name = env.npm_config_user_agent?.split("/")[0];
  return name !== undefined && isManager(name) ? name : undefined;
}

/**
 * Resolves the manager to drive at `cwd`. In order: the caller's
 * choice, the host's, the project the library detects by walking up
 * from `cwd`, the manager that invoked this process, then npm. Always
 * resolves — "we could not tell" is not an outcome.
 *
 * Two inherited behaviors of package-manager-detector, deliberate and
 * documented so they are not rediscovered as bugs: the walk goes to the
 * filesystem root with no project boundary, so a lockfile above the
 * project counts; and within one directory a package.json
 * `packageManager` field beats a lockfile.
 */
export async function resolvePackageManager(request: {
  readonly cwd: string;
  /** The host's environment, never the process's. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The caller's explicit choice. */
  readonly override?: PackageManagerId;
  /** What the host declared on `Runtime.packageManager`. */
  readonly host?: PackageManagerId;
}): Promise<PackageManagerId> {
  const chosen = request.override ?? request.host;
  if (chosen !== undefined) {
    return chosen;
  }
  const detected = await detect({ cwd: request.cwd });
  if (detected !== null && isManager(detected.name)) {
    return detected.name;
  }
  return invokingManager(request.env) ?? "npm";
}

interface Spelling {
  readonly install: (
    packages: readonly string[],
    dev: boolean,
  ) => PackageManagerCommands;
  readonly run: (
    packageName: string,
    args: readonly string[],
  ) => PackageManagerCommand;
}

/**
 * The characters a POSIX shell hands to a command unchanged. Everything
 * else — whitespace, `|`, `>`, `$`, `*`, quotes — either moves an
 * argument boundary or is syntax the shell acts on, and the line is
 * offered to the user as the command to run by hand: it has to reach
 * their package manager as the argv the engine composed.
 */
const SHELL_SAFE = /^[A-Za-z0-9_@%+=:,./-]+$/;

/**
 * Single quotes, because a POSIX shell expands nothing inside them; a
 * single quote in the entry itself has to leave and re-enter them.
 * Known limitation: this is not a Windows rule — cmd.exe treats `'` as
 * an ordinary character and reads `%` and `^` — so a line pasted into
 * cmd.exe or PowerShell is not quoted for those shells.
 */
function shellQuote(entry: string): string {
  if (SHELL_SAFE.test(entry)) {
    return entry;
  }
  return `'${entry.replaceAll("'", String.raw`'\''`)}'`;
}

function spell(file: string, args: readonly string[]): PackageManagerCommand {
  return { file, args, line: [file, ...args].map(shellQuote).join(" ") };
}

function addSpelling(file: string): Spelling["install"] {
  return (packages, dev) => [
    spell(file, ["add", ...(dev ? ["-D"] : []), ...packages]),
  ];
}

const SEMVER =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const PACKAGE_NAME =
  /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i;

/** Whether a specifier names one exact version, as in `name@1.2.3` or
 *  `@scope/name@1.2.3-rc.1`: a strict semver 2.0 version, never a range,
 *  tag, alias, git, file or URL spec. */
export function isExactSpecifier(specifier: string): boolean {
  const at = specifier.indexOf("@", 1);
  return (
    at !== -1 &&
    PACKAGE_NAME.test(specifier.slice(0, at)) &&
    SEMVER.test(specifier.slice(at + 1))
  );
}

function requestedName(specifier: string): string {
  const at = specifier.indexOf("@", 1);
  return at === -1 ? specifier : specifier.slice(0, at);
}

/**
 * npm alone saves `name@1.2.3` as `^1.2.3`, and its `--save-exact` also
 * pins ranges and tags to the version it resolved. So a mixed request
 * first runs the plain `npm add` of every specifier, then pins the exact
 * ones with `npm add --save-exact`: the pin cannot change what the plain
 * add resolved, and if it fails every package is still installed. A
 * package the request names more than once is left out of the pin, since
 * the plain add keeps whichever of its specifiers came last.
 */
const npmAddSpelling: Spelling["install"] = (packages, dev) => {
  const add = (flags: readonly string[], specifiers: readonly string[]) =>
    spell("npm", ["add", ...(dev ? ["-D"] : []), ...flags, ...specifiers]);
  if (packages.every(isExactSpecifier) && packages.length > 0) {
    return [add(["--save-exact"], packages)];
  }
  const names = packages.map(requestedName);
  const pin = packages.filter(
    (specifier, index) =>
      isExactSpecifier(specifier) &&
      names.indexOf(names[index]) === names.lastIndexOf(names[index]),
  );
  return pin.length === 0
    ? [add([], packages)]
    : [add([], packages), add(["--save-exact"], pin)];
};

/**
 * Every command line the engine will run, for every manager and both
 * forms. Nothing else in the engine spells a manager command.
 */
const SPELLINGS: Readonly<Record<PackageManagerId, Spelling>> = {
  npm: {
    install: npmAddSpelling,
    run: (packageName, args) => spell("npx", [packageName, ...args]),
  },
  pnpm: {
    install: addSpelling("pnpm"),
    run: (packageName, args) => spell("pnpm", ["dlx", packageName, ...args]),
  },
  yarn: {
    install: addSpelling("yarn"),
    run: (packageName, args) => spell("yarn", ["dlx", packageName, ...args]),
  },
  bun: {
    install: addSpelling("bun"),
    run: (packageName, args) => spell("bunx", [packageName, ...args]),
  },
  deno: {
    install: (packages, dev) => [
      spell("deno", [
        "add",
        ...(dev ? ["--dev"] : []),
        ...packages.map((specifier) => `npm:${specifier}`),
      ]),
    ],
    run: (packageName, args) =>
      spell("deno", ["run", "-A", `npm:${packageName}`, ...args]),
  },
};

/** Adds dependencies to the project: the invocations to run in order,
 *  more than one only where a manager cannot save every specifier as
 *  given in one. */
export function installCommands(
  manager: PackageManagerId,
  request: {
    readonly packages: readonly string[];
    readonly dev?: boolean;
  },
): PackageManagerCommands {
  return SPELLINGS[manager].install(request.packages, request.dev ?? false);
}

/** Runs a package's bin once, without adding a dependency. */
export function runCommand(
  manager: PackageManagerId,
  request: {
    readonly package: string;
    readonly args?: readonly string[];
  },
): PackageManagerCommand {
  return SPELLINGS[manager].run(request.package, request.args ?? []);
}
