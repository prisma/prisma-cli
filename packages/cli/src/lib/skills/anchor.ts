// biome-ignore-all lint/performance/noAwaitInLoops: the walk goes up one directory at a time and stops at the first workspace declaration.
import { realpath } from "node:fs/promises";
import path from "node:path";
import { declaresWorkspace, workspaceMemberDirs } from "./workspace-members";

/**
 * The directory the agent skill copies, the `.prisma/skills.json`
 * opt-out and the skills config are read from. Inside a workspace
 * member it is the workspace root, because the root's sync collects
 * skills from every member's installed packages, so the copies live
 * there. The nearest directory at or above cwd that declares a
 * workspace decides: when it is an ancestor and lists cwd, or a
 * directory cwd is inside, as a member, it is the anchor. Otherwise
 * the anchor is cwd.
 */
export async function skillsAnchor(cwd: string): Promise<string> {
  const here = path.resolve(cwd);
  let dir = here;
  while (!(await declaresWorkspace(dir))) {
    const parent = path.dirname(dir);
    if (parent === dir) {
      return here;
    }
    dir = parent;
  }
  return dir !== here && (await isInsideMemberOf(dir, here)) ? dir : here;
}

async function isInsideMemberOf(root: string, cwd: string): Promise<boolean> {
  const realCwd = await realpathOr(cwd);
  for (const member of await workspaceMemberDirs(root)) {
    if (isSameOrInside(realCwd, await realpathOr(member))) {
      return true;
    }
  }
  return false;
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
