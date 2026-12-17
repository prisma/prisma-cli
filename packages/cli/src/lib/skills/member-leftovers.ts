// biome-ignore-all lint/performance/noAwaitInLoops: a member holds a handful of copies, each resolved once.
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { AGENT_SKILL_DIRS } from "./allowlist";
import { skillsStatePath } from "./opt-out";
import { type OrphanedSkill, readSkillsStatus } from "./status";

/**
 * What an earlier CLI, which anchored skills at the directory it ran
 * in, may have left in a workspace member: skill copies it stamped,
 * a `.prisma/skills.json` opt-out, and a postinstall hook. Now that
 * the skills live at the workspace root, nothing updates the copies,
 * the opt-out is not read, and the hook only resyncs the root.
 */
export interface MemberLeftovers {
  readonly member: string;
  /** The copies this CLI stamped that are really in the member's own
   *  folder. One a link puts elsewhere, such as in the workspace
   *  root's agent directories or a package's files, is not one of
   *  them: deleting it would delete what the link points to. */
  readonly copies: readonly OrphanedSkill[];
  readonly optOutFile: string | null;
  readonly postinstallHook: boolean;
}

export async function readMemberLeftovers(
  member: string,
  root: string,
): Promise<MemberLeftovers> {
  const status = await readSkillsStatus(member, { agents: [], members: [] });
  const optOutFile = skillsStatePath(member);
  return {
    member,
    copies: await ownCopies(member, root, status.orphans),
    optOutFile: (await exists(optOutFile)) ? optOutFile : null,
    postinstallHook: await hasSkillsSyncHook(member),
  };
}

async function ownCopies(
  member: string,
  root: string,
  orphans: readonly OrphanedSkill[],
): Promise<OrphanedSkill[]> {
  const realMember = await realpathOr(member);
  const rootAgentDirs = await Promise.all(
    Object.values(AGENT_SKILL_DIRS).map((dir) =>
      realpathOr(path.join(root, dir)),
    ),
  );
  const copies: OrphanedSkill[] = [];
  for (const orphan of orphans) {
    const dirs: string[] = [];
    for (const dir of orphan.dirs) {
      const real = await realpathOr(path.join(member, dir, orphan.skill));
      if (
        isSameOrInside(real, realMember) &&
        !rootAgentDirs.some((rootDir) => isSameOrInside(real, rootDir))
      ) {
        dirs.push(dir);
      }
    }
    if (dirs.length > 0) {
      copies.push({ ...orphan, dirs });
    }
  }
  return copies;
}

async function realpathOr(target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch {
    return path.resolve(target);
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

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

export async function hasSkillsSyncHook(member: string): Promise<boolean> {
  try {
    const manifest = JSON.parse(
      await readFile(path.join(member, "package.json"), "utf8"),
    ) as { scripts?: { postinstall?: unknown } };
    const hook = manifest.scripts?.postinstall;
    return typeof hook === "string" && hook.includes("skills sync");
  } catch {
    return false;
  }
}
