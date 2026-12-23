import path from "node:path";
import { findEnclosingWorkspace, repositoryDirs } from "../workspace";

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
