import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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
   * the same command there. It updates the lockfile to match, also in
   * CI and in a project that freezes it, because the caller has just
   * changed package.json and a frozen install could only fail.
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
  readonly line: string;
}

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

function spell(file: string, args: readonly string[]): PackageManagerCommand {
  return { file, args, line: [file, ...args].map(shellQuote).join(" ") };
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
    // Yarn 2 and later refuse the same way, and take --no-immutable;
    // Yarn 1 does not lock in CI and does not know that flag. See
    // installDependenciesCommand.
    installDependencies: spell("yarn", ["install"]),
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

/** Installs what package.json already lists, allowing the lockfile to
 *  change. `yarnBerry` says the project uses Yarn 2 or later. */
export function installDependenciesCommand(
  manager: PackageManagerId,
  options: { readonly yarnBerry?: boolean } = {},
): PackageManagerCommand {
  if (manager === "yarn" && options.yarnBerry === true) {
    return spell("yarn", ["install", "--no-immutable"]);
  }
  return SPELLINGS[manager].installDependencies;
}

/**
 * Whether the Yarn that will run is Yarn 2 or later. The Yarn that
 * invoked this process decides first. Otherwise, walking up from `cwd`,
 * the nearest directory with a sign decides, as Corepack picks the Yarn
 * from the nearest `packageManager` field: in each directory, that
 * field (or `devEngines.packageManager`), then a `.yarnrc.yml`, which
 * only Yarn 2+ reads, then a `yarn.lock`, which Yarn 2+ writes with a
 * `__metadata:` section. With no sign, Yarn 1: sending Yarn 1 the flag
 * only Yarn 2+ knows would fail everywhere, while the plain form fails
 * Yarn 2+ only in CI.
 */
export function usesYarnBerry(
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const invoking = env.npm_config_user_agent?.match(YARN_USER_AGENT);
  if (invoking) {
    return Number(invoking[1]) >= 2;
  }
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    const declared = declaredYarnMajor(join(dir, "package.json"));
    if (declared !== undefined) {
      return declared >= 2;
    }
    if (isFile(join(dir, ".yarnrc.yml"))) {
      return true;
    }
    const lockfile = readIfFile(join(dir, "yarn.lock"));
    if (lockfile !== undefined) {
      return BERRY_LOCKFILE.test(lockfile);
    }
    if (dirname(dir) === dir) {
      return false;
    }
  }
}

/** The Yarn major a package.json names, if it names Yarn. */
function declaredYarnMajor(path: string): number | undefined {
  const text = readIfFile(path);
  if (text === undefined) {
    return undefined;
  }
  let manifest: {
    packageManager?: unknown;
    devEngines?: { packageManager?: { name?: unknown; version?: unknown } };
  };
  try {
    manifest = JSON.parse(text);
  } catch {
    return undefined;
  }
  const field = declaredField(manifest);
  const match = field?.match(YARN_FIELD);
  return match ? Number(match[1]) : undefined;
}

function declaredField(manifest: {
  packageManager?: unknown;
  devEngines?: { packageManager?: { name?: unknown; version?: unknown } };
}): string | undefined {
  if (typeof manifest.packageManager === "string") {
    return manifest.packageManager;
  }
  const engine = manifest.devEngines?.packageManager;
  return engine?.name === "yarn" && typeof engine.version === "string"
    ? `yarn@${engine.version}`
    : undefined;
}

const YARN_FIELD = /^yarn@\D*(\d+)/;
const YARN_USER_AGENT = /^yarn\/(\d+)\./;
const BERRY_LOCKFILE = /^__metadata:/m;

function isFile(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

function readIfFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

/** Runs a package's bin once, without adding a dependency. */
export function runCommand(
  manager: PackageManagerId,
  request: {
    readonly package: string;
    readonly args?: readonly string[];
  },
  options: { readonly yarnBerry?: boolean } = {},
): PackageManagerCommand {
  // Yarn 1 has no `dlx`; fall back to npx, which ships with npm.
  if (manager === "yarn" && options.yarnBerry === false) {
    return spell("npx", [request.package, ...(request.args ?? [])]);
  }
  return SPELLINGS[manager].run(request.package, request.args ?? []);
}
