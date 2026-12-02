import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { skillsStatePath } from "./opt-out";
import {
  type OrphanedSkill,
  readSkillsStatus,
  type SkillsStatus,
} from "./status";

/**
 * What an earlier CLI, which anchored skills at the directory it ran
 * in, may have left in a workspace member: skill copies it stamped,
 * a `.prisma/skills.json` opt-out, and a postinstall hook. Now that
 * the skills live at the workspace root, nothing updates the copies,
 * the opt-out is not read, and the hook only resyncs the root.
 */
export interface MemberLeftovers {
  readonly member: string;
  /** The copies this CLI stamped, which sync removes. A copy that a
   *  link puts inside a package's files, or a link target of the
   *  member's agent directories, is not one of them. */
  readonly copies: readonly OrphanedSkill[];
  /** The member's state, for sync to remove `copies` with. */
  readonly status: SkillsStatus;
  readonly optOutFile: string | null;
  readonly postinstallHook: boolean;
}

export async function readMemberLeftovers(
  member: string,
): Promise<MemberLeftovers> {
  const status = await readSkillsStatus(member, { agents: [], members: [] });
  const optOutFile = skillsStatePath(member);
  return {
    member,
    copies: status.orphans,
    status,
    optOutFile: (await exists(optOutFile)) ? optOutFile : null,
    postinstallHook: await hasSkillsSyncHook(member),
  };
}

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

async function hasSkillsSyncHook(member: string): Promise<boolean> {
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
