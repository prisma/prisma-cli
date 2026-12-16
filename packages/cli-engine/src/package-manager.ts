import { detect } from "package-manager-detector/detect";
import type { CliStructuredError, Result } from "./protocol";

/** The package managers the engine knows how to drive. */
export type PackageManagerId = "npm" | "pnpm" | "yarn" | "bun";

/**
 * ctx.packages: what a command declaring `installsPackages` may do to
 * the user's project. Every operation resolves — a manager that failed
 * is a value, not a throw — except under cancellation, which throws the
 * abort reason so the run settles the way Ctrl-C settles everywhere
 * else. None may be called while another is still running.
 *
 * Success carries nothing back: the command line stays with the engine,
 * which announces it, streams the manager's output under it, and puts
 * the redacted spelling on a failure's next action.
 */
export interface PackageOperations {
  /** Adds dependencies to the project. */
  install(request: {
    /** Specifiers as the user would type them, e.g. "prisma@latest". */
    readonly packages: readonly string[];
    readonly dev?: boolean;
    /** Defaults to ctx.cwd. */
    readonly cwd?: string;
    /** Overrides detection, so a caller can retry with another manager. */
    readonly manager?: PackageManagerId;
  }): Promise<Result<void, CliStructuredError>>;

  /**
   * Installs the dependencies package.json already lists, as they are
   * written: `npm install`, `pnpm install`, `yarn install` or
   * `bun install`. A command that needs exact lines writes them into
   * package.json and then calls this, because `install` hands the
   * specifiers to the manager's `add`, which saves each with the
   * manager's own range prefix. In a member of a workspace, the
   * manager installs the whole workspace, as it does when a person runs
   * the same command there.
   */
  installDependencies(request?: {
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
  /** Variables the child needs beside the host's own environment. */
  readonly env?: Readonly<Record<string, string>>;
  readonly line: string;
}

/** One package-manager execution, handed to the host to spawn. */
export interface PackageManagerRunRequest {
  readonly file: string;
  readonly args: readonly string[];
  /** Set on the child on top of the host's own environment. */
  readonly env?: Readonly<Record<string, string>>;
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
  ) => PackageManagerCommand;
  readonly installDependencies: PackageManagerCommand;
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

function spell(
  file: string,
  args: readonly string[],
  env?: Readonly<Record<string, string>>,
): PackageManagerCommand {
  const assignments = Object.entries(env ?? {}).map(
    ([name, value]) => `${name}=${shellQuote(value)}`,
  );
  return {
    file,
    args,
    ...(env === undefined ? {} : { env }),
    line: [...assignments, ...[file, ...args].map(shellQuote)].join(" "),
  };
}

function addSpelling(file: string): Spelling["install"] {
  return (packages, dev) =>
    spell(file, ["add", ...(dev ? ["-D"] : []), ...packages]);
}

/**
 * Every command line the engine will run, for every manager and both
 * forms. Nothing else in the engine spells a manager command.
 */
const SPELLINGS: Readonly<Record<PackageManagerId, Spelling>> = {
  npm: {
    install: addSpelling("npm"),
    installDependencies: spell("npm", ["install"]),
    run: (packageName, args) => spell("npx", [packageName, ...args]),
  },
  pnpm: {
    install: addSpelling("pnpm"),
    // With CI set, pnpm refuses to change the lockfile unless told to,
    // and this runs after the caller changed package.json.
    installDependencies: spell("pnpm", ["install", "--no-frozen-lockfile"]),
    run: (packageName, args) => spell("pnpm", ["dlx", packageName, ...args]),
  },
  yarn: {
    install: addSpelling("yarn"),
    // The same refusal in Yarn 2 and later. Yarn 1 does not lock in CI,
    // and rejects their --no-immutable flag, so the setting goes in the
    // environment, which Yarn 1 ignores.
    installDependencies: spell("yarn", ["install"], {
      YARN_ENABLE_IMMUTABLE_INSTALLS: "false",
    }),
    run: (packageName, args) => spell("yarn", ["dlx", packageName, ...args]),
  },
  bun: {
    install: addSpelling("bun"),
    installDependencies: spell("bun", ["install"]),
    run: (packageName, args) => spell("bunx", [packageName, ...args]),
  },
};

/** Adds dependencies to the project. */
export function installCommand(
  manager: PackageManagerId,
  request: {
    readonly packages: readonly string[];
    readonly dev?: boolean;
  },
): PackageManagerCommand {
  return SPELLINGS[manager].install(request.packages, request.dev ?? false);
}

/** Installs what package.json already lists. */
export function installDependenciesCommand(
  manager: PackageManagerId,
): PackageManagerCommand {
  return SPELLINGS[manager].installDependencies;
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
