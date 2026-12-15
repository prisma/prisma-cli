/**
 * What `skills sync` and `skills list` print under `--json`, and `init`'s
 * skills step. An absent value is left out.
 */

/** An agent harness, such as `claude` or `cursor`. This CLI adds agents
 *  as harnesses appear, so a reader must expect new names. */
type AgentNameJson = string;

export interface SkillsPackageOutput {
  /** An installed package that ships skills. */
  package: string;
  version: string;
  /** Other versions workspace members resolve; the highest was synced. */
  conflictingVersions: string[];
}

export interface SkillsSyncJson {
  projectRoot: string;
  /** The agents whose directories this run covered. Empty when the config
   *  records `agents: []`. */
  agents: AgentNameJson[];
  packages: SkillsPackageOutput[];
  /** Every skill name the installed packages ship. */
  skills: string[];
  /** Skills this run wrote. */
  synced: { skill: string; library: string; version: string; dirs: string[] }[];
  /** Copies this run removed. `library` is left out when the copy's stamp
   *  names no package. */
  pruned: { skill: string; library?: string; dirs: string[] }[];
  /** Directories left alone because they hold a skill this CLI does not
   *  manage. */
  refused: { skill: string; dirs: string[] }[];
  /** Whether the install-time check is turned off. */
  checkDisabled: boolean;
}

export interface SkillsListJson {
  projectRoot: string;
  agents: AgentNameJson[];
  packages: SkillsPackageOutput[];
  skills: {
    skill: string;
    library: string;
    version: string;
    upToDate: boolean;
    /** The skill's copy in each agent's directory. */
    targets: {
      dir: string;
      /** Left out when the directory holds no synced copy. */
      syncedVersion?: string;
      /** `synced`, `stale`, `absent` or `unmanaged`. */
      state: "synced" | "stale" | "absent" | "unmanaged";
    }[];
  }[];
  /** Copies nothing wants any more; the next sync removes them. */
  orphaned: { skill: string; library?: string; dirs: string[] }[];
  checkDisabled: boolean;
  /** Whether every copy is current. */
  upToDate: boolean;
}
