// biome-ignore-all lint/performance/noAwaitInLoops: the walk goes up one directory at a time and stops at the first workspace declaration; members are compared one at a time and the first match ends the search.
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { declaresWorkspace, workspaceMemberDirs } from "./workspace-members";

export interface SkillsAnchor {
  /** Where the copies, the opt-out and the skills config are read. */
  readonly dir: string;
  /** The workspace member cwd is in, when `dir` is its workspace root. */
  readonly member: string | null;
  /** The workspace's members, when the walk already expanded them. */
  readonly members: readonly string[] | undefined;
}

/**
 * The directory the agent skill copies, the `.prisma/skills.json`
 * opt-out and the skills config are read from. Inside a workspace
 * member it is the workspace root, because the root's sync collects
 * skills from every member's installed packages, so the copies live
 * there. The nearest directory at or above cwd that declares a
 * workspace decides: when it is an ancestor and lists cwd, or a
 * directory cwd is inside, as a member, it is the anchor. Otherwise
 * the anchor is cwd. Like config discovery, the walk stops at the
 * repository boundary, and outside a repository looks at cwd alone.
 */
export async function resolveSkillsAnchor(cwd: string): Promise<SkillsAnchor> {
  const here = path.resolve(cwd);
  return (
    (await findEnclosingWorkspace(here, repositoryDirs(here))) ?? {
      dir: here,
      member: null,
      members: undefined,
    }
  );
}

export interface EnclosingWorkspace {
  readonly dir: string;
  readonly member: string;
  readonly members: readonly string[];
}

/** The workspace declared by the nearest of `candidates` that declares
 *  one, when it is above `here` and lists `here`, or a directory `here`
 *  is inside, as a member. `strict` is `workspaceMemberDirs`'s. */
export async function findEnclosingWorkspace(
  here: string,
  candidates: readonly string[],
  options?: { strict?: boolean },
): Promise<EnclosingWorkspace | null> {
  for (const dir of candidates) {
    if (!(await declaresWorkspace(dir))) {
      continue;
    }
    if (dir === here) {
      return null;
    }
    const members = await workspaceMemberDirs(dir, options);
    const member = await memberContaining(members, here);
    return member === null ? null : { dir, member, members };
  }
  return null;
}

/** `start` and each directory above it up to the nearest one holding a
 *  `.git` entry; `start` alone when there is none. */
function repositoryDirs(start: string): string[] {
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
