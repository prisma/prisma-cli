/**
 * The staleness check every command runs. Skills are copies of files
 * that ship inside the Prisma packages a project installs, so they go
 * out of date whenever those packages move and nothing re-copies them.
 * The project's postinstall normally does; this catches every way that
 * can be bypassed, by naming the mismatch once.
 *
 * It never changes the exit code and is not conditioned on a TTY:
 * agents run without one and are who this is for.
 */

import {
  type NoticeRuntime,
  noticesAreOff,
  writeNotice,
} from "./advisory-notice";
import {
  loadSkillsConfig,
  type ProjectConfigLoader,
  skillsConfigLoader,
} from "./commands/skills/config";
import { commandWords, configPathFromArgv } from "./lib/argv";
import { agentSkillDirs, DEFAULT_AGENTS } from "./lib/skills/allowlist";
import { resolveSkillsAnchor } from "./lib/skills/anchor";
import { readSkillsCheckDisabled } from "./lib/skills/opt-out";
import {
  readSkillsStatus,
  type SkillStatus,
  type SkillsStatus,
} from "./lib/skills/status";
import { getCliName } from "./lib/version";

export interface SkillsCheckRuntime extends NoticeRuntime {
  readonly cwd: string;
  /** The Runtime's config loader, so the notice reads the same chain
   *  through the same seam as the commands. */
  readonly loadConfig: ProjectConfigLoader;
}

export const SKILLS_CHECK_ENV_VAR = "PRISMA_SKILLS_CHECK";

export async function maybeWriteSkillsStaleNotice(
  runtime: SkillsCheckRuntime,
): Promise<void> {
  if (isSuppressedByInvocation(runtime)) {
    return;
  }

  try {
    // The persisted opt-out is one small file; reading it first spares
    // an opted-out project the package and directory scans, and the
    // notice never reads the orphan list.
    const anchor = await resolveSkillsAnchor(runtime.cwd);
    if (await readSkillsCheckDisabled(anchor.dir)) {
      return;
    }
    // Read over every known agent's directory first: the configured
    // agents are always a subset of the known set, so a project that is
    // current across the full set is current for any config, and the
    // config file — a TypeScript transpile, far more than everything
    // else the check does — is evaluated at most once, and only when
    // the full set already reads as out of date.
    const status = await readSkillsStatus(anchor.dir, {
      orphans: false,
      checkDisabled: false,
      members: anchor.members,
    });
    if (status.upToDate) {
      return;
    }
    const configPath = configPathFromArgv(runtime.argv);
    // A broken config falls back to the default agent set rather than
    // silencing the check; the commands that consume it report it.
    const loaded = await loadSkillsConfig(
      skillsConfigLoader(anchor, configPath, runtime.loadConfig),
      configPath,
    );
    if (loaded.isOk() && !loaded.value.config.check) {
      return;
    }
    const agents = loaded.isOk() ? loaded.value.config.agents : DEFAULT_AGENTS;
    // `agents: []` is the recorded choice to install no agent skills,
    // so there is nothing to keep current.
    if (agents.length === 0) {
      return;
    }
    const dirs = agentSkillDirs(agents);
    const sentence = staleNoticeSentence(status, dirs);
    if (sentence === null) {
      return;
    }
    writeNotice(runtime, {
      text: `${sentence}. Run: ${getCliName()} skills sync`,
      markdown: `${sentence}.\n- Sync agent skills: \`${getCliName()} skills sync\``,
    });
  } catch {
    // The check is advisory: a project it cannot read is not a failure
    // of the command the user actually ran.
    return;
  }
}

/** The first skill with a stale or never-synced copy in one of the
 *  configured directories — what the check names in its one line. */
function firstOutdatedSkillIn(
  status: SkillsStatus,
  dirs: readonly string[],
): SkillStatus | null {
  return (
    status.skills.find((skill) =>
      skill.targets.some(
        (target) =>
          dirs.includes(target.dir) &&
          (target.state === "stale" || target.state === "absent"),
      ),
    ) ?? null
  );
}

function staleNoticeSentence(
  status: SkillsStatus,
  dirs: readonly string[],
): string | null {
  const outdated = firstOutdatedSkillIn(status, dirs);
  if (outdated === null) {
    return null;
  }

  const synced = outdated.targets.find(
    (target) => dirs.includes(target.dir) && target.state === "stale",
  )?.syncedVersion;
  return (
    `Prisma agent skills are out of date (installed ${outdated.library} ` +
    `${outdated.version}, synced ${synced ?? "none"})`
  );
}

/** The off switches that cost nothing to read. */
function isSuppressedByInvocation(runtime: SkillsCheckRuntime): boolean {
  if (runtime.env[SKILLS_CHECK_ENV_VAR] === "0") {
    return true;
  }
  // The commands that fix this must not also complain about it: the
  // skills group, and init, which either syncs or was explicitly told
  // not to (--skills none) — nagging is wrong either way.
  const [group] = commandWords(runtime.argv);
  return group === "skills" || group === "init" || noticesAreOff(runtime);
}
