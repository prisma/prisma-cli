import { readFileSync, statSync } from "node:fs";
import path from "node:path";

export type AgentPackageManager = "bun" | "npm" | "pnpm" | "yarn";

const LOCKFILE_PACKAGE_MANAGERS: Array<{
  packageManager: AgentPackageManager;
  fileNames: string[];
}> = [
  { packageManager: "bun", fileNames: ["bun.lock", "bun.lockb"] },
  {
    packageManager: "pnpm",
    fileNames: ["pnpm-lock.yaml", "pnpm-workspace.yaml"],
  },
  { packageManager: "yarn", fileNames: ["yarn.lock"] },
  {
    packageManager: "npm",
    fileNames: ["package-lock.json", "npm-shrinkwrap.json"],
  },
];

export async function resolveSkillsPackageRunner(options: {
  cwd: string;
  signal: AbortSignal;
}): Promise<string[]> {
  return resolvePackageRunner(options);
}

export async function resolvePackageRunner(options: {
  cwd: string;
  signal: AbortSignal;
}): Promise<string[]> {
  options.signal.throwIfAborted();
  const packageManager =
    detectPackageManagerSync(options.cwd, options.signal) ?? "npm";
  options.signal.throwIfAborted();

  return packageRunnerForPackageManager(
    packageManager,
    usesYarnBerrySync(options.cwd),
  );
}

export function resolvePackageRunnerSync(cwd: string): string[] {
  const packageManager = detectPackageManagerSync(cwd) ?? "npm";
  return packageRunnerForPackageManager(packageManager, usesYarnBerrySync(cwd));
}

/**
 * Whether the project's Yarn is version 2 or later: a `packageManager`
 * field naming yarn@2+, a `.yarnrc.yml` (only Yarn 2+ reads it), or a
 * Berry lockfile (`__metadata:` section). Yarn 1 has no `dlx`.
 */
function usesYarnBerrySync(cwd: string): boolean {
  let directory = path.resolve(cwd);
  while (true) {
    const declared = readPackageJsonYarnMajor(directory);
    if (declared !== undefined) {
      return declared >= 2;
    }
    if (fileExists(path.join(directory, ".yarnrc.yml"))) {
      return true;
    }
    try {
      const lockfile = readFileSync(path.join(directory, "yarn.lock"), "utf8");
      return /^__metadata:/m.test(lockfile);
    } catch (error) {
      if (!isMissingFileError(error)) {
        throw error;
      }
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      return false;
    }
    directory = parent;
  }
}

function readPackageJsonYarnMajor(directory: string): number | undefined {
  let content: string;
  try {
    content = readFileSync(path.join(directory, "package.json"), "utf8");
  } catch (error) {
    if (isMissingFileError(error)) {
      return undefined;
    }
    throw error;
  }
  try {
    const packageJson = JSON.parse(content) as { packageManager?: unknown };
    if (typeof packageJson.packageManager !== "string") {
      return undefined;
    }
    const match = packageJson.packageManager
      .trim()
      .toLowerCase()
      .match(/^yarn@\D*(\d+)/);
    return match ? Number(match[1]) : undefined;
  } catch {
    return undefined;
  }
}

export async function detectPackageManager(
  cwd: string,
  signal: AbortSignal,
): Promise<AgentPackageManager | null> {
  signal.throwIfAborted();
  const packageManager = detectPackageManagerSync(cwd, signal);
  signal.throwIfAborted();
  return packageManager;
}

export function detectPackageManagerSync(
  cwd: string,
  signal?: AbortSignal,
): AgentPackageManager | null {
  let directory = path.resolve(cwd);

  while (true) {
    signal?.throwIfAborted();

    const packageJsonManager = readPackageJsonPackageManager(directory);
    if (packageJsonManager) {
      return packageJsonManager;
    }

    const lockfileManager = readLockfilePackageManager(directory, signal);
    if (lockfileManager) {
      return lockfileManager;
    }

    const parent = path.dirname(directory);
    if (parent === directory) {
      return null;
    }
    directory = parent;
  }
}

function readPackageJsonPackageManager(
  directory: string,
): AgentPackageManager | null {
  const packageJsonPath = path.join(directory, "package.json");
  let content: string;

  try {
    content = readFileSync(packageJsonPath, "utf8");
  } catch (error) {
    if (isMissingFileError(error)) {
      return null;
    }
    throw error;
  }

  try {
    const packageJson = JSON.parse(content) as { packageManager?: unknown };
    return parsePackageManager(packageJson.packageManager);
  } catch {
    return null;
  }
}

function readLockfilePackageManager(
  directory: string,
  signal?: AbortSignal,
): AgentPackageManager | null {
  for (const candidate of LOCKFILE_PACKAGE_MANAGERS) {
    for (const fileName of candidate.fileNames) {
      signal?.throwIfAborted();
      if (fileExists(path.join(directory, fileName))) {
        return candidate.packageManager;
      }
    }
  }

  return null;
}

function fileExists(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch (error) {
    if (isMissingFileError(error)) {
      return false;
    }
    throw error;
  }
}

function parsePackageManager(value: unknown): AgentPackageManager | null {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim().toLowerCase();
  if (normalized === "bun" || normalized.startsWith("bun@")) return "bun";
  if (normalized === "pnpm" || normalized.startsWith("pnpm@")) return "pnpm";
  if (normalized === "yarn" || normalized.startsWith("yarn@")) return "yarn";
  if (normalized === "npm" || normalized.startsWith("npm@")) return "npm";

  return null;
}

/** The command that installs what package.json already declares —
 *  init writes the version into the manifest, so a plain install is
 *  right for every manager. */
export function resolveInstallCommandSync(cwd: string): string {
  return installCommandForPackageManager(
    detectPackageManagerSync(cwd) ?? "npm",
  );
}

function installCommandForPackageManager(
  packageManager: AgentPackageManager,
): string {
  switch (packageManager) {
    case "bun":
      return "bun install";
    case "pnpm":
      return "pnpm install";
    case "yarn":
      return "yarn install";
    case "npm":
      return "npm install";
  }
}

/** How the project's package manager runs a bin the project already
 *  installed. None of these downloads a package that is not installed,
 *  and none runs a package.json script of the same name in its place,
 *  as `yarn run` and `bun run` would. */
export function installedBinRunner(
  packageManager: AgentPackageManager,
): string {
  switch (packageManager) {
    case "bun":
      return "bunx --no-install";
    case "pnpm":
      return "pnpm exec";
    case "yarn":
      return "yarn exec";
    case "npm":
      return "npx --no-install";
  }
}

function packageRunnerForPackageManager(
  packageManager: AgentPackageManager,
  yarnBerry = true,
): string[] {
  switch (packageManager) {
    case "bun":
      return ["bunx"];
    case "pnpm":
      return ["pnpm", "dlx"];
    case "yarn":
      // Yarn 1 has no `dlx`; fall back to npx, which ships with npm.
      return yarnBerry ? ["yarn", "dlx"] : ["npx", "-y"];
    case "npm":
      return ["npx", "-y"];
  }
}

function isMissingFileError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
}
