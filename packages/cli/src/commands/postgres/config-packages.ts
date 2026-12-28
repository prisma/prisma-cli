/** Adds the packages that prisma.config.ts imports, for `postgres create --service`. */
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type {
  CommandContext,
  PackageManagerId,
  PackageOperations,
} from "@prisma/cli-engine";
import type {
  CliStructuredError,
  Result as EngineResult,
} from "@prisma/cli-engine/protocol";
import { Result, TaggedError } from "better-result";
import {
  type ResolvedPackage,
  resolvePackage,
} from "../../lib/resolve-package";
import { getCliVersion } from "../../lib/version";
import { repositoryDirs } from "../../lib/workspace";
import {
  DEPENDENCY_FIELDS,
  isPlainObject,
  type ManifestFile,
  readManifest,
  writeManifest,
} from "../init";

const COMPOSER_PACKAGES = [
  "@prisma/composer",
  "@prisma/composer-prisma-cloud",
] as const;

/** One install adds `prisma`; a second one adds the packages that `prisma` does not make resolvable. */
const MAX_INSTALLS = 2;

type InstallContext = Pick<CommandContext<undefined, never>, "report"> & {
  readonly packages: PackageOperations;
};

/** package.json can't take the packages: it is missing, is not a JSON object, or can't be written. */
export class ManifestUnusable extends TaggedError("ManifestUnusable")<{
  problem: "missing" | "unreadable" | "unwritable";
}>() {}

export class InstallFailed extends TaggedError("InstallFailed")<{
  cause: CliStructuredError;
  /** What was being added, as `name@version`. */
  added: readonly string[];
}>() {}

/**
 * The package as a config file in `dir` can import it. A pnpm launcher sets
 * NODE_PATH, which makes `resolvePackage` find packages that only this
 * process can reach, so the package must also be in a node_modules folder.
 * Yarn PnP has no such folder.
 */
export async function installedPackage(
  dir: string,
  name: string,
): Promise<ResolvedPackage | null> {
  const isInProject =
    process.versions.pnp !== undefined ||
    foldersUpFrom(dir).some((folder) =>
      existsSync(path.join(folder, "node_modules", name)),
    );
  return isInProject ? resolvePackage(dir, name) : null;
}

function foldersUpFrom(dir: string): readonly string[] {
  const parent = path.dirname(dir);
  return parent === dir ? [dir] : [dir, ...foldersUpFrom(parent)];
}

/** The range a dependency field of package.json gives the package. */
export function declaredRange(
  manifest: Readonly<Record<string, unknown>>,
  name: string,
): string | undefined {
  return DEPENDENCY_FIELDS.map((field) => manifest[field])
    .map((dependencies) =>
      isPlainObject(dependencies) ? dependencies[name] : undefined,
    )
    .find((range) => typeof range === "string");
}

/**
 * Installs until `prisma` and what the config file loads with it resolve from
 * `dir`, and returns what it added to package.json.
 */
export async function installConfigPackages(
  dir: string,
  manager: PackageManagerId,
  ctx: InstallContext,
): Promise<Result<readonly string[], ManifestUnusable | InstallFailed>> {
  const added: string[] = [];
  for (let install = 0; install < MAX_INSTALLS; install += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: the second install depends on what the first one made resolvable.
    const declared = await declareMissing(dir, manager);
    if (declared.isErr()) {
      return Result.err(declared.error);
    }
    if (declared.value === undefined) {
      break;
    }
    added.push(...declared.value);
    const installed = await runInstall(dir, manager, ctx);
    if (!installed.ok) {
      return Result.err(new InstallFailed({ cause: installed.failure, added }));
    }
  }
  return Result.ok(added);
}

const PNPM_WORKSPACE_FILE = "pnpm-workspace.yaml";
const ESBUILD_IGNORED = /ERR_PNPM_IGNORED_BUILDS[\s\S]*\besbuild@/;

/**
 * Runs the install. pnpm 11 and later fail it until the project allows or
 * skips each install script, and `prisma` brings esbuild, which works
 * without its own. So esbuild's is skipped in pnpm-workspace.yaml, where the
 * install of a deploy reads it too, and the install runs again.
 */
async function runInstall(
  dir: string,
  manager: PackageManagerId,
  ctx: InstallContext,
): Promise<EngineResult<void, CliStructuredError>> {
  const installed = await ctx.packages.installDependencies({
    cwd: dir,
    manager,
  });
  if (
    installed.ok ||
    !ESBUILD_IGNORED.test(String(installed.failure.meta?.stderrTail))
  ) {
    return installed;
  }
  const file =
    repositoryDirs(dir)
      .map((folder) => path.join(folder, PNPM_WORKSPACE_FILE))
      .find((candidate) => existsSync(candidate)) ??
    path.join(dir, PNPM_WORKSPACE_FILE);
  const text = await readFile(file, "utf8").catch(() => "");
  const skipped = skipEsbuildScript(text);
  if (skipped === undefined) {
    return installed;
  }
  await writeFile(file, skipped);
  ctx.report({
    kind: "message",
    severity: "info",
    text: `pnpm stopped because esbuild has an install script. It works without it, so ${PNPM_WORKSPACE_FILE} now skips the script. Installing again.`,
  });
  return ctx.packages.installDependencies({ cwd: dir, manager });
}

const ALLOW_BUILDS_KEY = /^allowBuilds\s*:/m;
const ALLOW_BUILDS_BLOCK =
  /^allowBuilds:[ \t]*(\r?\n)((?:[ \t]+.*(?:\r?\n|$))*)/m;
const ESBUILD_LINE = /^([ \t]+)esbuild:.*$/m;
const LINE_INDENT = /^[ \t]+/;

/** `esbuild: false` under `allowBuilds`. Undefined for a layout this can't change as text. */
export function skipEsbuildScript(text: string): string | undefined {
  if (!ALLOW_BUILDS_KEY.test(text)) {
    const separator = text === "" || text.endsWith("\n") ? "" : "\n";
    return `${text}${separator}allowBuilds:\n  esbuild: false\n`;
  }
  const block = ALLOW_BUILDS_BLOCK.exec(text);
  if (block === null) {
    return undefined;
  }
  const [whole, eol = "\n", entries = ""] = block;
  const indent = LINE_INDENT.exec(entries)?.[0] ?? "  ";
  const decided = ESBUILD_LINE.test(entries)
    ? entries.replace(ESBUILD_LINE, "$1esbuild: false")
    : `${indent}esbuild: false${eol}${entries}`;
  return text.replace(whole, () => `allowBuilds:${eol}${decided}`);
}

/**
 * Adds the packages that are missing and that package.json doesn't list yet,
 * and returns them as `name@version`. Undefined when none is missing.
 */
async function declareMissing(
  dir: string,
  manager: PackageManagerId,
): Promise<Result<readonly string[] | undefined, ManifestUnusable>> {
  const read = await readManifest(dir);
  const isListed = (name: string) =>
    read.kind === "parsed" &&
    declaredRange(read.file.object, name) !== undefined;
  // A package in this folder's node_modules that package.json doesn't list is gone after the next clean install.
  const isLeftOver = (name: string) =>
    !isListed(name) && existsSync(path.join(dir, "node_modules", name));

  const resolved = await installedPackage(dir, "prisma");
  const prisma = isLeftOver("prisma") ? null : resolved;
  const composer = (await unresolvedComposerPackages(dir)).concat(
    // Only pnpm keeps what `prisma` depends on out of this folder.
    manager === "pnpm" ? COMPOSER_PACKAGES.filter(isLeftOver) : [],
  );
  const peers =
    manager === "yarn" && prisma !== null ? await unresolvedPeers(dir) : [];
  if (prisma !== null && composer.length === 0 && peers.length === 0) {
    return Result.ok(undefined);
  }
  if (read.kind !== "parsed") {
    return Result.err(
      new ManifestUnusable({
        problem: read.kind === "missing" ? "missing" : "unreadable",
      }),
    );
  }
  // pnpm lets a project import only what its own package.json lists, so the Composer packages go in with a new `prisma`.
  const needsComposer =
    prisma !== null || (manager === "pnpm" && !isListed("prisma"));
  const unlisted = [
    ...(needsComposer ? composer : []),
    ...(prisma === null ? ["prisma"] : []),
  ].filter((name) => !isListed(name));
  const versions = [
    ...(await versionsOf(unlisted, prisma)),
    ...peers.filter(([name]) => !isListed(name)),
  ];
  const problem =
    versions.length === 0 ? undefined : await declare(read.file, versions);
  return problem === undefined
    ? Result.ok(versions.map(([name, version]) => `${name}@${version}`))
    : Result.err(new ManifestUnusable({ problem }));
}

async function unresolvedComposerPackages(
  dir: string,
): Promise<readonly string[]> {
  const resolved = await Promise.all(
    COMPOSER_PACKAGES.map((name) => installedPackage(dir, name)),
  );
  return COMPOSER_PACKAGES.filter((_, at) => resolved[at] === null);
}

/** What the ORM package needs from the app. Yarn doesn't install it, and without it prisma.config.ts doesn't load. */
async function unresolvedPeers(
  dir: string,
): Promise<ReadonlyArray<readonly [string, string]>> {
  const orm = await installedPackage(dir, "@prisma/orm-postgres");
  const read = orm === null ? undefined : await readManifest(orm.dir);
  if (orm === null || read?.kind !== "parsed") {
    return [];
  }
  const { peerDependencies = {}, peerDependenciesMeta = {} } = read.file
    .object as {
    peerDependencies?: Record<string, string>;
    peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  };
  const required = Object.entries(peerDependencies).filter(
    ([name]) => peerDependenciesMeta[name]?.optional !== true,
  );
  const resolved = await Promise.all(
    required.map(([name]) => installedPackage(orm.dir, name)),
  );
  return required.filter((_, at) => resolved[at] === null);
}

/** `prisma` at this CLI's version, and each Composer package at the version that `prisma` uses, because a second copy stops `prisma deploy`. */
function versionsOf(
  names: readonly string[],
  prisma: ResolvedPackage | null,
): Promise<ReadonlyArray<readonly [string, string]>> {
  return Promise.all(
    names.map(async (name) => {
      if (name === "prisma") {
        return [name, getCliVersion()] as const;
      }
      const used = await resolvePackage(
        prisma?.dir ?? import.meta.dirname,
        name,
      );
      if (used === null) {
        throw new Error(`the installed prisma package has no ${name}`);
      }
      return [name, used.version] as const;
    }),
  );
}

/** Adds the packages to devDependencies, each before the first name that sorts after it. */
async function declare(
  file: ManifestFile,
  versions: ReadonlyArray<readonly [string, string]>,
): Promise<ManifestUnusable["problem"] | undefined> {
  const { devDependencies = {} } = file.object;
  if (!isPlainObject(devDependencies)) {
    return "unreadable";
  }
  const entries: [string, unknown][] = Object.entries(devDependencies);
  for (const [name, version] of versions) {
    const next = entries.findIndex(([other]) => other > name);
    entries.splice(next === -1 ? entries.length : next, 0, [name, version]);
  }
  file.object.devDependencies = Object.fromEntries(entries);
  return (await writeManifest(file)) ? undefined : "unwritable";
}

/** The files that an install can change, in the app's folder or in a workspace root above it. */
export const INSTALL_FILES = [
  "package.json",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
] as const;
