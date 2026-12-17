import { defineCommand } from "@prisma/cli-engine";
import { notOk, ok } from "@prisma/cli-engine/protocol";
import { readMemberLeftovers } from "../../lib/skills/member-leftovers";
import { readSkillsStatus } from "../../lib/skills/status";
import { outputSchemaFor } from "../../result-schemas";
import {
  anchoredSkills,
  skillsConfigSection,
  skillsConfigUnusableStructuredError,
} from "./config";
import { memberLeftoverDiagnostics } from "./member";
import { listPresentations } from "./presentation";
import type { SkillsListResult } from "./results";
import { packageReports, versionConflictDiagnostics } from "./sync";

export const skillsListCommand = defineCommand({
  outputSchema: outputSchemaFor("skills list"),
  help: {
    summary: "Show which Prisma agent skills are installed in this project",
    description:
      "Shows each skill, the package and version it came from, and whether the synced copies are current. Run 'skills sync' to bring stale copies up to date. Run inside a package of a pnpm, npm, Yarn or bun workspace, it reports the workspace root: the copies, and the prisma.config.ts that names the agents, are the root's.",
    examples: ["skills list", "skills list --json"],
  },
  needs: { config: skillsConfigSection },
  handler: async (_args, ctx) => {
    const anchored = await anchoredSkills(ctx);
    if (anchored.isErr()) {
      return notOk(skillsConfigUnusableStructuredError(anchored.error));
    }
    const { anchor, config } = anchored.value;

    const status = await readSkillsStatus(anchor.dir, {
      agents: config.agents,
      members: anchor.members,
    });
    const leftovers =
      anchor.member === null
        ? []
        : memberLeftoverDiagnostics(
            await readMemberLeftovers(anchor.member, anchor.dir),
            anchor.dir,
          );
    const result: SkillsListResult = {
      projectRoot: status.projectRoot,
      agents: config.agents,
      packages: packageReports(status.packages),
      skills: status.skills.map((skill) => ({
        skill: skill.skill,
        library: skill.library,
        version: skill.version,
        upToDate: skill.upToDate,
        targets: skill.targets.map((target) => ({
          dir: target.dir,
          syncedVersion: target.syncedVersion,
          state: target.state,
        })),
      })),
      orphaned: status.orphans.map((orphan) => ({
        skill: orphan.skill,
        library: orphan.library,
        dirs: orphan.dirs,
      })),
      checkDisabled: status.checkDisabled || !config.check,
      upToDate: status.upToDate,
    };

    return ok(
      ctx.present(
        {
          data: result,
          diagnostics: [
            ...anchored.value.diagnostics,
            ...versionConflictDiagnostics(status.packages),
            ...leftovers,
          ],
        },
        listPresentations(result),
      ),
    );
  },
});
