import { existsSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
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

export interface SecondPackageCopy {
  readonly name: string;
  readonly project: PackageCopy;
  readonly cli: PackageCopy;
}

export const ORM_PACKAGES: readonly CheckedPackage[] = [
  { name: "@prisma/orm-toolchain" },
  { name: "@prisma/orm-framework" },
];

export const COMPOSER_PACKAGES: readonly CheckedPackage[] = [
  ...ORM_PACKAGES,
  { name: "@prisma/composer", via: "@prisma/composer-cli" },
];

/**
 * The packages whose copy in the project is not the copy the shell
 * would load. The project's copy is searched for upward from
 * `anchorDir` to the repository boundary, the way config discovery
 * searches; the shell's copy resolves from `shellModuleFile`. A package
 * missing on either side, or unreadable, is left out.
 */
export async function findSecondPackageCopies(request: {
  readonly anchorDir: string;
  readonly shellModuleFile: string;
  readonly packages: readonly CheckedPackage[];
}): Promise<readonly SecondPackageCopy[]> {
  const found = await Promise.all(
    request.packages.map(async (checked) => {
      const project = await findProjectPackage(request.anchorDir, checked.name);
      if (project === null) {
        return null;
      }
      const cli = await findShellPackage(request.shellModuleFile, checked);
      return cli === null || cli.path === project.path
        ? null
        : { name: checked.name, project, cli };
    }),
  );
  return found.filter((copy) => copy !== null);
}

/** The nearest `node_modules/<name>` at or above `anchorDir`, inside its
 *  repository. Not `require.resolve`: that answers real paths, so it
 *  could not tell a copy above the repository from one inside it. */
export async function findProjectPackage(
  anchorDir: string,
  name: string,
): Promise<PackageCopy | null> {
  try {
    const packageDir = searchDirs(path.resolve(anchorDir))
      .map((dir) => path.join(dir, "node_modules", name))
      .find((candidate) => existsSync(path.join(candidate, "package.json")));
    return packageDir === undefined ? null : await readCopy(packageDir);
  } catch {
    return null;
  }
}

async function findShellPackage(
  shellModuleFile: string,
  checked: CheckedPackage,
): Promise<PackageCopy | null> {
  try {
    let fromDir = path.dirname(shellModuleFile);
    if (checked.via !== undefined) {
      const carrier = await resolvePackage(fromDir, checked.via);
      if (carrier === null) {
        return null;
      }
      fromDir = carrier.dir;
    }
    const resolved = await resolvePackage(fromDir, checked.name);
    return resolved === null ? null : await readCopy(resolved.dir);
  } catch {
    return null;
  }
}

async function readCopy(packageDir: string): Promise<PackageCopy | null> {
  const dir = await realpath(packageDir);
  const manifest = JSON.parse(
    await readFile(path.join(dir, "package.json"), "utf8"),
  ) as { version?: unknown };
  return typeof manifest.version === "string"
    ? { version: manifest.version, path: dir }
    : null;
}

/** Upward from `start` to the first directory holding a `.git` entry,
 *  that directory included; `start` alone when there is none. */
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
