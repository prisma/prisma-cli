import { existsSync, statSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { realpathOr } from "@prisma/cli-engine";
import { Result, TaggedError } from "better-result";
import { resolvePackage } from "./resolve-package";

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

/** A package the project has a second copy of: the project's copy and
 *  the CLI's. */
export interface SecondCopy {
  readonly name: string;
  readonly project: PackageCopy;
  readonly cli: PackageCopy;
}

/** What a search found: the second copies, and the packages it could
 *  not compare because a copy could not be read. */
export interface SecondCopySearch {
  readonly secondCopies: readonly SecondCopy[];
  readonly unreadable: readonly PackageCopyUnreadableError[];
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
 * The directory the project's packages are loaded from: the directory
 * of the `--config` file's real path when one is named, because the
 * engine evaluates the real file, otherwise the directory of the
 * nearest `prisma.config.ts` at or above `cwd` within its repository,
 * otherwise `cwd`. Config files further up are not searched from: a
 * repository-wide config may import nothing from a product, and a copy
 * beside it would refuse a command that works.
 */
export function projectPackageDir(
  cwd: string,
  configPath: string | undefined,
): string {
  if (configPath !== undefined) {
    return path.dirname(realpathOr(path.resolve(cwd, configPath)));
  }
  const start = realpathOr(path.resolve(cwd));
  return (
    searchDirs(start).find((dir) => isFile(path.join(dir, CONFIG_FILE_NAME))) ??
    start
  );
}

/**
 * The packages the project has a second copy of. The project's copy is
 * looked for from `projectDir`; the shell's copy resolves from
 * `shellModuleFile`. A package missing on either side is left out; one
 * whose copy cannot be read is reported as unreadable instead.
 */
export async function findSecondCopies(request: {
  readonly projectDir: string;
  readonly shellModuleFile: string;
  readonly packages: readonly CheckedPackage[];
}): Promise<SecondCopySearch> {
  const results = await Promise.all(
    request.packages.map((checked) =>
      Result.gen(async function* () {
        const project = yield* Result.await(
          findProjectPackage(request.projectDir, checked.name),
        );
        if (project === null) {
          return Result.ok(null);
        }
        const cli = yield* Result.await(
          findShellPackage(request.shellModuleFile, checked),
        );
        return Result.ok(
          cli === null || cli.path === project.path
            ? null
            : { name: checked.name, project, cli },
        );
      }),
    ),
  );
  const secondCopies: SecondCopy[] = [];
  const unreadable: PackageCopyUnreadableError[] = [];
  for (const result of results) {
    if (result.isErr()) {
      unreadable.push(result.error);
    } else if (result.value !== null) {
      secondCopies.push(result.value);
    }
  }
  return { secondCopies, unreadable };
}

/** The nearest `node_modules/<name>` at or above `dir`, inside its
 *  repository. Not `require.resolve`: that answers real paths, so it
 *  could not tell a copy above the repository from one inside it, and a
 *  stray `~/node_modules` must not count as the project's. */
export async function findProjectPackage(
  dir: string,
  name: string,
): Promise<Result<PackageCopy | null, PackageCopyUnreadableError>> {
  const found = await findProjectInstall(dir, name);
  return found.map((install) => install?.copy ?? null);
}

export interface ProjectInstall {
  readonly copy: PackageCopy;
  /** The `node_modules` folder the package was found in, as found,
   *  before links are followed. */
  readonly nodeModules: string;
}

/** `findProjectPackage`, also saying where the package was found. */
export async function findProjectInstall(
  dir: string,
  name: string,
): Promise<Result<ProjectInstall | null, PackageCopyUnreadableError>> {
  const nodeModules = searchDirs(path.resolve(dir))
    .map((candidate) => path.join(candidate, "node_modules"))
    .find((candidate) =>
      existsSync(path.join(candidate, name, "package.json")),
    );
  if (nodeModules === undefined) {
    return Result.ok(null);
  }
  const copy = await readCopy(path.join(nodeModules, name));
  return copy.map((read) => ({ copy: read, nodeModules }));
}

async function findShellPackage(
  shellModuleFile: string,
  checked: CheckedPackage,
): Promise<Result<PackageCopy | null, PackageCopyUnreadableError>> {
  let fromDir = path.dirname(shellModuleFile);
  if (checked.via !== undefined) {
    const carrier = await resolvePackage(fromDir, checked.via);
    if (carrier === null) {
      return Result.ok(null);
    }
    fromDir = carrier.dir;
  }
  const resolved = await resolvePackage(fromDir, checked.name);
  return resolved === null ? Result.ok(null) : readCopy(resolved.dir);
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
      try: () => JSON.parse(text) as { version?: unknown } | null,
      catch: unreadable,
    });
    if (typeof manifest?.version !== "string") {
      return Result.err(unreadable("package.json has no version"));
    }
    return Result.ok({ version: manifest.version, path: dir });
  });
}

/** Upward from `start` to the first directory holding a `.git` entry,
 *  that directory included; `start` alone when there is none. The same
 *  range config discovery searches. */
export function searchDirs(start: string): readonly string[] {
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
