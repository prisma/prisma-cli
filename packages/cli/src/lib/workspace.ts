// biome-ignore-all lint/performance/noAwaitInLoops: the walk stops at the first workspace declaration; members are compared one at a time and the first match ends the search.
import { existsSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { PnpmTool, YarnTool } from "@manypkg/tools";

/**
 * The workspace member directories declared by the root's workspace
 * config, expanded from its globs by @manypkg/tools. Enumeration reads
 * the declared globs from plain files (pnpm-workspace.yaml or
 * package.json) and its glob expansion ignores node_modules, so a
 * package is resolvable from a member directory only because the user
 * declared that member — never because something was found by scanning.
 *
 * PnpmTool covers pnpm; YarnTool reads the package.json `workspaces`
 * field in both its array and `{ packages }` forms, which is how npm,
 * Yarn (Plug'n'Play included — the globs live in plain files), and bun
 * all declare their members. Only directories holding a package.json
 * come back.
 */
export async function workspaceMemberDirs(root: string): Promise<string[]> {
  const dirs = new Set<string>();
  if (await hasPnpmWorkspace(root)) {
    for (const dir of await memberDirsVia(PnpmTool, root)) {
      dirs.add(dir);
    }
  }
  if (await hasPackageJsonWorkspaces(root)) {
    for (const dir of await memberDirsVia(YarnTool, root)) {
      dirs.add(dir);
    }
  }
  dirs.delete(path.resolve(root));
  return [...dirs].sort();
}

/** Whether `dir` declares a workspace: a pnpm-workspace.yaml, or a
 *  package.json with a `workspaces` field. */
export async function declaresWorkspace(dir: string): Promise<boolean> {
  return (await hasPnpmWorkspace(dir)) || (await hasPackageJsonWorkspaces(dir));
}

interface WorkspaceTool {
  getPackages(directory: string): Promise<{
    packages: readonly { dir: string }[];
  }>;
}

async function memberDirsVia(
  tool: WorkspaceTool,
  root: string,
): Promise<string[]> {
  try {
    const { packages } = await tool.getPackages(root);
    return packages.map((pkg) => path.resolve(pkg.dir));
  } catch {
    return [];
  }
}

async function hasPnpmWorkspace(root: string): Promise<boolean> {
  try {
    await readFile(path.join(root, "pnpm-workspace.yaml"), "utf8");
    return true;
  } catch {
    return false;
  }
}

async function hasPackageJsonWorkspaces(root: string): Promise<boolean> {
  try {
    const manifest = JSON.parse(
      await readFile(path.join(root, "package.json"), "utf8"),
    ) as { workspaces?: unknown };
    return manifest.workspaces !== undefined;
  } catch {
    return false;
  }
}

/** `start` and each directory above it up to the nearest one holding a
 *  `.git` entry, that one included; `start` alone when there is none.
 *  The same range config discovery searches. */
export function repositoryDirs(start: string): string[] {
  const dirs = [start];
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, ".git"))) {
      return dirs;
    }
    if (path.dirname(dir) === dir) {
      return [start];
    }
    dirs.push(path.dirname(dir));
  }
}

export interface EnclosingWorkspace {
  readonly dir: string;
  readonly member: string;
  readonly members: readonly string[];
}

/** The workspace declared by the nearest of `candidates` that declares
 *  one, when it is above `here` and lists `here`, or a directory `here`
 *  is inside, as a member. */
export async function findEnclosingWorkspace(
  here: string,
  candidates: readonly string[],
): Promise<EnclosingWorkspace | null> {
  for (const dir of candidates) {
    if (!(await declaresWorkspace(dir))) {
      continue;
    }
    if (dir === here) {
      return null;
    }
    const members = await workspaceMemberDirs(dir);
    const member = await memberContaining(members, here);
    return member === null ? null : { dir, member, members };
  }
  return null;
}

/** The member `cwd` is in. Paths are compared as written first, and
 *  through symbolic links only when that finds nothing. */
async function memberContaining(
  members: readonly string[],
  cwd: string,
): Promise<string | null> {
  const written = members.find((member) => isSameOrInside(cwd, member));
  if (written !== undefined) {
    return written;
  }
  const realCwd = await realpathOr(cwd);
  for (const member of members) {
    if (isSameOrInside(realCwd, await realpathOr(member))) {
      return member;
    }
  }
  return null;
}

async function realpathOr(target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch {
    return target;
  }
}

function isSameOrInside(target: string, dir: string): boolean {
  const relative = path.relative(dir, target);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}
