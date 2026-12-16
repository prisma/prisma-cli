/**
 * The post-login skills tip. Login is the moment a developer sets a
 * project up, so it points at `skills sync` when the project's synced
 * agent skills do not match its installed Prisma packages. Silent in
 * CI, in a directory with no skill-bearing Prisma packages, when the
 * copies are current, and when the check is opted out.
 */
import { detectCI } from "@prisma/cli-engine";

import { resolvePrismaCliPackageCommand } from "../../lib/agent/cli-command";
import { resolveSkillsAnchor } from "../../lib/skills/anchor";
import { readSkillsStatus } from "../../lib/skills/status";
import {
  loadSkillsConfig,
  projectConfigLoader,
  skillsConfigLoader,
} from "../skills/config";

const SKILLS_SYNC_ARGS = ["skills", "sync"] as const;

export interface AgentSetupTipContext {
  readonly cwd: string;
  /** The file `--config` named, so the tip reads the config the rest
   *  of the run read. */
  readonly configPath: string | undefined;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly signal: AbortSignal;
}

export async function resolveAgentSetupTipCommand(
  ctx: AgentSetupTipContext,
): Promise<string | null> {
  if (detectCI(ctx.env)) {
    return null;
  }

  // The tip resolves after the credential is stored: a project the
  // status scan or command resolver cannot read must not fail a login
  // that succeeded.
  try {
    const anchor = await resolveSkillsAnchor(ctx.cwd);
    // A broken config falls back to the default agent set; the skills
    // commands report it.
    const loaded = await loadSkillsConfig(
      skillsConfigLoader(anchor, ctx.configPath, projectConfigLoader(ctx.cwd)),
      ctx.configPath,
    );
    if (loaded.isOk() && !loaded.value.config.check) {
      return null;
    }
    const status = await readSkillsStatus(anchor.dir, {
      orphans: false,
      agents: loaded.isOk() ? loaded.value.config.agents : undefined,
      members: anchor.members,
    });
    if (
      status.packages.length === 0 ||
      status.upToDate ||
      status.checkDisabled
    ) {
      return null;
    }
    return await resolvePrismaCliPackageCommand({
      cwd: ctx.cwd,
      signal: ctx.signal,
      args: SKILLS_SYNC_ARGS,
    });
  } catch {
    return null;
  }
}
