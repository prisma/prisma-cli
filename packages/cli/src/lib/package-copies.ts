import { existsSync, statSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { realpathOr } from "@prisma/cli-engine";
import { Result, TaggedError } from "better-result";
import { resolvePackage } from "./skills/resolve";

export interface CheckedPackage {
  readonly name: string;
  /** The shell's dependency that carries this package, when the shell
   *  does not depend on it directly. */
  readonly via?: string;
}

export interface PackageCopy {
  readonly version: string;
  readonly path: string;
}

/** One package installed twice: the project's copy and the CLI's. */
export interface MismatchedPackageCopies {
  readonly name: string;
  readonly project: PackageCopy;
  readonly cli: PackageCopy;
}

export const ORM_COMMAND_PACKAGES: readonly CheckedPackage[] = [
  { name: "@prisma/orm-toolchain" },
  { name: "@prisma/orm-framework" },
];

export const COMPOSER_COMMAND_PACKAGES: readonly CheckedPackage[] = [
  ...ORM_COMMAND_PACKAGES,
  { name: "@prisma/composer", via: "@prisma/composer-cli" },
];

const CONFIG_FILE_NAME = "prisma.config.ts";

export class PackageCopyUnreadableError extends TaggedError(
  "PackageCopyUnreadableError",
)<{
  message: string;
  cause: unknown;
  packageDir: string;
}>() {
  constructor(packageDir: string, cause: unknown) {
    super({
      message: `The package at ${packageDir} could not be read.`,
      cause,
      packageDir,
    });
  }
}

/**
 * The directories the project's packages are loaded from: each one
 * holding a config file that discovery would collect, from the start
 * directory up to the repository boundary, because each config file
 * resolves its imports from its own directory. The start directory is
 * the `--config` file's directory when one is named, otherwise `cwd`;
 * it alone is returned when no config file is found. A `parent` key is
 * not followed: reading it means evaluating the file.
 */
export function projectPackageDirs(
  cwd: string,
  configPath: string | undefined,
): readonly string[] {
  const start = realpathOr(
    configPath === undefined
      ? path.resolve(cwd)
      : path.dirname(path.resolve(cwd, configPath)),
  );
  const withConfig = searchDirs(start).filter((dir) =>
    isFile(path.join(dir, CONFIG_FILE_NAME)),
  );
  if (configPath !== undefined && withConfig[0] !== start) {
    return [start, ...withConfig];
  }
  return withConfig.length === 0 ? [start] : withConfig;
}

/**
 * The packages whose project copy is not the copy the shell would load.
 * The project's copies are looked for from each of `projectDirs`; the
 * shell's copy resolves from `shellModuleFile`. A package missing or
 * unreadable on either side is left out, so the check never stops a
 * command it cannot judge.
 */
export async function findMismatchedPackageCopies(request: {
  readonly projectDirs: readonly string[];
  readonly shellModuleFile: string;
  readonly packages: readonly CheckedPackage[];
}): Promise<readonly MismatchedPackageCopies[]> {
  const perPackage = await Promise.all(
    request.packages.map(async (checked) => {
      const projectCopies = await Promise.all(
        request.projectDirs.map((dir) => findProjectPackage(dir, checked.name)),
      );
      const distinct = new Map<string, PackageCopy>();
      for (const copy of projectCopies) {
        if (copy !== null) {
          distinct.set(copy.path, copy);
        }
      }
      if (distinct.size === 0) {
        return [];
      }
      const cli = await findShellPackage(request.shellModuleFile, checked);
      if (cli === null) {
        return [];
      }
      return [...distinct.values()]
        .filter((project) => project.path !== cli.path)
        .map((project) => ({ name: checked.name, project, cli }));
    }),
  );
  return perPackage.flat();
}

/** The nearest `node_modules/<name>` at or above `dir`, inside its
 *  repository. Not `require.resolve`: that answers real paths, so it
 *  could not tell a copy above the repository from one inside it, and a
 *  stray `~/node_modules` must not count as the project's. */
export async function findProjectPackage(
  dir: string,
  name: string,
): Promise<PackageCopy | null> {
  const packageDir = searchDirs(path.resolve(dir))
    .map((candidate) => path.join(candidate, "node_modules", name))
    .find((candidate) => existsSync(path.join(candidate, "package.json")));
  return packageDir === undefined ? null : readableCopy(packageDir);
}

async function findShellPackage(
  shellModuleFile: string,
  checked: CheckedPackage,
): Promise<PackageCopy | null> {
  let fromDir = path.dirname(shellModuleFile);
  if (checked.via !== undefined) {
    const carrier = await resolvePackage(fromDir, checked.via);
    if (carrier === null) {
      return null;
    }
    fromDir = carrier.dir;
  }
  const resolved = await resolvePackage(fromDir, checked.name);
  return resolved === null ? null : readableCopy(resolved.dir);
}

/** An unreadable copy counts as absent: the check fails open. */
async function readableCopy(packageDir: string): Promise<PackageCopy | null> {
  const copy = await readCopy(packageDir);
  return copy.isOk() ? copy.value : null;
}

function readCopy(
  packageDir: string,
): Promise<Result<PackageCopy, PackageCopyUnreadableError>> {
  const unreadable = (cause: unknown) =>
    new PackageCopyUnreadableError(packageDir, cause);
  return Result.gen(async function* () {
    const dir = yield* Result.await(
      Result.tryPromise({ try: () => realpath(packageDir), catch: unreadable }),
    );
    const text = yield* Result.await(
      Result.tryPromise({
        try: () => readFile(path.join(dir, "package.json"), "utf8"),
        catch: unreadable,
      }),
    );
    const manifest = yield* Result.try({
      try: () => JSON.parse(text) as { version?: unknown },
      catch: unreadable,
    });
    if (typeof manifest.version !== "string") {
      return Result.err(unreadable("package.json has no version"));
    }
    return Result.ok({ version: manifest.version, path: dir });
  });
}

/** Upward from `start` to the first directory holding a `.git` entry,
 *  that directory included; `start` alone when there is none. The same
 *  range config discovery searches. */
function searchDirs(start: string): readonly string[] {
  const dirs = [start];
  let current = start;
  while (!existsSync(path.join(current, ".git"))) {
    const parent = path.dirname(current);
    if (parent === current) {
      return [start];
    }
    current = parent;
    dirs.push(current);
  }
  return dirs;
}

function isFile(file: string): boolean {
  const stat = Result.try(() => statSync(file, { throwIfNoEntry: false }));
  return stat.isOk() && stat.value?.isFile() === true;
}
