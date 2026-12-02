// biome-ignore-all lint/performance/noAwaitInLoops: the allowlist is walked in order — a package resolved from an earlier directory decides what a later one is compared against — and the reads are a handful of stats on small files.
import { lstat, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { type ResolvedPackage, resolvePackage } from "../resolve-package";
import { compareVersionStrings } from "../semver-order";
import {
  AGENT_SKILL_DIRS,
  type AgentName,
  agentSkillDirs,
  DEFAULT_AGENTS,
  isSkillSourcePackage,
  KNOWN_AGENTS,
  PACKAGE_SKILLS_DIR,
  SKILL_SOURCE_PACKAGES,
} from "./allowlist";
import { readSkillStamp, type SkillStamp } from "./frontmatter";
import { readSkillsCheckDisabled } from "./opt-out";
import { workspaceMemberDirs } from "./workspace-members";

export interface InstalledSourcePackage {
  readonly name: string;
  readonly version: string;
  readonly dir: string;
  /** Every directory this package resolves to across the root and the
   *  workspace members, the winning `dir` among them. */
  readonly dirs: readonly string[];
  /** Every version this package resolves to across the root and the
   *  workspace members, when the members disagree. */
  readonly conflictingVersions: readonly string[];
}

/** "unmanaged": the directory holds a SKILL.md this CLI did not write —
 *  unstamped, unreadable, or stamped by a package outside the
 *  allowlist — or lies, through a link, in a package's files (only
 *  its skills directory when the project is inside that package).
 *  Sync never touches it. A directory without a SKILL.md
 *  reads as "absent" so an interrupted copy is repaired by the next
 *  sync. */
export type SkillTargetState = "synced" | "stale" | "absent" | "unmanaged";

export interface SkillTarget {
  /** Harness directory, relative to the project root. */
  readonly dir: string;
  /** Where the copy is on disk, the directory sync writes. */
  readonly copyDir: string;
  readonly syncedVersion: string | null;
  readonly state: SkillTargetState;
}

export interface SkillStatus {
  readonly skill: string;
  readonly library: string;
  readonly version: string;
  readonly sourceDir: string;
  readonly targets: readonly SkillTarget[];
  readonly upToDate: boolean;
}

/** A copy this CLI installed that nothing wants any more: its source
 *  package is no longer installed, the package no longer ships it, or
 *  it sits in the directory of an agent the config no longer names. */
export interface OrphanedSkill {
  readonly skill: string;
  readonly library: string | null;
  readonly dirs: readonly string[];
}

export interface SkillsStatus {
  readonly projectRoot: string;
  readonly checkDisabled: boolean;
  readonly packages: readonly InstalledSourcePackage[];
  readonly skills: readonly SkillStatus[];
  readonly orphans: readonly OrphanedSkill[];
  readonly upToDate: boolean;
}

export interface SkillsStatusOptions {
  /** Set false to skip the orphan scan; the staleness notice never
   *  reads it. */
  readonly orphans?: boolean;
  /** The agents whose skill directories the status covers; every known
   *  agent when absent. */
  readonly agents?: readonly AgentName[];
  /** An opt-out flag the caller already read from that root. */
  readonly checkDisabled?: boolean;
  /** The root's workspace members, when the caller already expanded
   *  them. */
  readonly members?: readonly string[];
}

/** Reads every skill the installed source packages ship and the state
 *  of each copy in the configured agents' directories, plus the copies
 *  the next sync will remove. */
export async function readSkillsStatus(
  cwd: string,
  options?: SkillsStatusOptions,
): Promise<SkillsStatus> {
  const projectRoot = path.resolve(cwd);
  const agents = options?.agents ?? DEFAULT_AGENTS;
  const dirs = agentSkillDirs(agents);
  const unconfiguredDirs = agentSkillDirs(
    KNOWN_AGENTS.filter((agent) => !agents.includes(agent)),
  );
  const checkDisabled =
    options?.checkDisabled ?? (await readSkillsCheckDisabled(projectRoot));
  const packages = await findInstalledSourcePackages(
    projectRoot,
    options?.members,
  );
  const sources = await collectSkillSources(packages);
  const linkedIntoPackage = await linkedIntoPackageTest(projectRoot, packages);
  const skills: SkillStatus[] = [];
  for (const source of sources.values()) {
    skills.push(
      await readSkillStatus(projectRoot, dirs, source, linkedIntoPackage),
    );
  }
  skills.sort((left, right) => left.skill.localeCompare(right.skill));

  return {
    projectRoot,
    checkDisabled,
    packages,
    skills,
    orphans:
      options?.orphans === false
        ? []
        : await findOrphanedSkills({
            projectRoot,
            dirs,
            provided: new Set(sources.keys()),
            unconfiguredDirs,
            wantedCopies: new Set(
              skills.flatMap((skill) =>
                skill.targets.map((target) => target.copyDir),
              ),
            ),
            linkTargets: await harnessLinkTargets(projectRoot),
            linkedIntoPackage,
          }),
    upToDate: skills.every((skill) => skill.upToDate),
  };
}

export interface SkillSource {
  readonly skill: string;
  readonly library: string;
  readonly version: string;
  readonly dir: string;
}

/**
 * The allowlisted packages installed in this project, resolved by name
 * from the project root and from each declared workspace member. Never
 * a directory scan.
 */
export async function findInstalledSourcePackages(
  projectRoot: string,
  members?: readonly string[],
): Promise<InstalledSourcePackage[]> {
  const searchDirs = [
    projectRoot,
    ...(members ?? (await workspaceMemberDirs(projectRoot))),
  ];
  const found: InstalledSourcePackage[] = [];

  for (const name of SKILL_SOURCE_PACKAGES) {
    const resolutions: ResolvedPackage[] = [];
    for (const dir of searchDirs) {
      const resolved = await resolvePackage(dir, name);
      if (resolved !== null) {
        resolutions.push(resolved);
      }
    }
    if (resolutions.length === 0) {
      continue;
    }

    const highest = resolutions.reduce((best, candidate) =>
      (compareVersionStrings(candidate.version, best.version) ?? 0) > 0
        ? candidate
        : best,
    );
    const versions = [...new Set(resolutions.map((one) => one.version))].sort();
    found.push({
      name,
      version: highest.version,
      dir: highest.dir,
      dirs: [...new Set(resolutions.map((one) => one.dir))],
      conflictingVersions: versions.length > 1 ? versions : [],
    });
  }

  return found;
}

/** Every skill tree the installed source packages ship, keyed by skill
 *  name. When two packages ship the same skill, the higher version
 *  wins — the public packages version in lockstep, so this only
 *  arbitrates a half-finished upgrade. */
export async function collectSkillSources(
  packages: readonly InstalledSourcePackage[],
): Promise<Map<string, SkillSource>> {
  const sources = new Map<string, SkillSource>();

  for (const installed of packages) {
    const skillsDir = path.join(installed.dir, PACKAGE_SKILLS_DIR);
    for (const skill of await skillDirectories(skillsDir)) {
      const existing = sources.get(skill);
      if (
        existing !== undefined &&
        (compareVersionStrings(installed.version, existing.version) ?? 0) <= 0
      ) {
        continue;
      }
      sources.set(skill, {
        skill,
        library: installed.name,
        version: installed.version,
        dir: path.join(skillsDir, skill),
      });
    }
  }

  return sources;
}

export async function readSkillTargets(
  cwd: string,
  agents: readonly AgentName[],
  source: SkillSource,
): Promise<SkillStatus> {
  const projectRoot = path.resolve(cwd);
  const dirs = [...new Set(agentSkillDirs(agents))];
  const realRoot = await resolveExisting(projectRoot);
  const realSourceDir = await resolveExisting(source.dir);
  const linkedIntoPackage = await linkedIntoPackageTest(projectRoot, []);
  const status = await readSkillStatus(
    projectRoot,
    dirs,
    source,
    async (copyDir, dir, skill) =>
      (await reachedThroughLink(projectRoot, path.join(dir, skill))) ||
      (await linkedIntoPackage(copyDir, dir, skill)) ||
      !isSameOrInside(copyDir, realRoot) ||
      isSameOrInside(copyDir, realSourceDir),
  );
  const targets: SkillTarget[] = [];
  for (const target of status.targets) {
    if (
      target.state === "absent" &&
      (await hasExistingEntries(target.copyDir))
    ) {
      targets.push({ ...target, state: "unmanaged" });
      continue;
    }
    targets.push(target);
  }
  return {
    ...status,
    targets,
    upToDate: targets.every(
      (target) => target.state === "synced" || target.state === "unmanaged",
    ),
  };
}

async function hasExistingEntries(dir: string): Promise<boolean> {
  try {
    const entries = await readdir(dir);
    return entries.length > 0;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ENOENT";
  }
}

async function readSkillStatus(
  projectRoot: string,
  dirs: readonly string[],
  source: SkillSource,
  linkedIntoPackage: LinkedIntoPackage,
): Promise<SkillStatus> {
  const targets: SkillTarget[] = [];
  for (const dir of dirs) {
    const copyDir = await locateCopy(path.join(projectRoot, dir, source.skill));
    const skillFile = path.join(copyDir, "SKILL.md");
    const stamp = await readSkillStamp(skillFile);
    targets.push({
      dir,
      copyDir,
      syncedVersion: stamp?.libraryVersion ?? null,
      state: (await linkedIntoPackage(copyDir, dir, source.skill))
        ? "unmanaged"
        : await targetState(skillFile, stamp, source.version),
    });
  }

  return {
    skill: source.skill,
    library: source.library,
    version: source.version,
    sourceDir: source.dir,
    targets,
    upToDate: targets.every(
      (target) => target.state === "synced" || target.state === "unmanaged",
    ),
  };
}

async function targetState(
  skillFile: string,
  stamp: SkillStamp | null,
  sourceVersion: string,
): Promise<SkillTargetState> {
  if (stamp === null) {
    // Only a SKILL.md that is genuinely missing is nobody's skill, so
    // sync may (re)write it — this is how an interrupted copy
    // self-heals. One that exists but cannot be read — or sits in a
    // directory that cannot be inspected — may be the user's; sync
    // must refuse it rather than destroy it.
    return (await missingFromDisk(skillFile)) ? "absent" : "unmanaged";
  }
  if (stamp.library === null || !isSkillSourcePackage(stamp.library)) {
    return "unmanaged";
  }
  return stamp.libraryVersion === sourceVersion ? "synced" : "stale";
}

async function missingFromDisk(target: string): Promise<boolean> {
  try {
    await stat(target);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

/**
 * Copies in the harness directories that this CLI installed — their
 * SKILL.md names an allowlisted package as its `library` — and that
 * nothing wants any more: in a configured directory, one no installed
 * package still provides; in the directory of an agent the config no
 * longer names, every one. A copy whose location on disk is, or holds,
 * a copy sync keeps or the target of a harness directory link is
 * wanted. A skill from anywhere
 * else, or a copy a link puts inside a package's files, is never
 * touched.
 */
async function findOrphanedSkills({
  projectRoot,
  dirs,
  provided,
  unconfiguredDirs,
  wantedCopies,
  linkTargets,
  linkedIntoPackage,
}: {
  readonly projectRoot: string;
  readonly dirs: readonly string[];
  readonly provided: ReadonlySet<string>;
  readonly unconfiguredDirs: readonly string[];
  readonly wantedCopies: ReadonlySet<string>;
  readonly linkTargets: ReadonlySet<string>;
  readonly linkedIntoPackage: LinkedIntoPackage;
}): Promise<OrphanedSkill[]> {
  const orphans = new Map<string, { library: string | null; dirs: string[] }>();
  const scan = [
    ...dirs.map((dir) => ({ dir, wanted: provided })),
    ...unconfiguredDirs.map((dir) => ({ dir, wanted: new Set<string>() })),
  ];

  for (const { dir, wanted } of scan) {
    const harnessDir = path.join(projectRoot, dir);
    for (const skill of await skillDirectories(harnessDir)) {
      if (wanted.has(skill)) {
        continue;
      }
      const library = await managingLibrary(harnessDir, skill);
      if (library === null) {
        continue;
      }
      const copyDir = await locateCopy(path.join(harnessDir, skill));
      const kept = [...wantedCopies, ...linkTargets];
      if (
        kept.some((keptDir) => isSameOrInside(keptDir, copyDir)) ||
        (await linkedIntoPackage(copyDir, dir, skill))
      ) {
        continue;
      }
      const entry = orphans.get(skill) ?? { library, dirs: [] };
      entry.dirs.push(dir);
      orphans.set(skill, entry);
    }
  }

  return [...orphans.entries()].map(([skill, entry]) => ({
    skill,
    library: entry.library,
    dirs: entry.dirs,
  }));
}

async function managingLibrary(
  harnessDir: string,
  skill: string,
): Promise<string | null> {
  const stamp = await readSkillStamp(path.join(harnessDir, skill, "SKILL.md"));
  if (
    stamp === null ||
    stamp.library === null ||
    !isSkillSourcePackage(stamp.library)
  ) {
    return null;
  }
  return stamp.library;
}

/**
 * Where the copy at `copyPath` is on disk. A link at `copyPath` is
 * followed only to a directory holding a SKILL.md; any other link is
 * itself the copy, so replacing it removes the link and never its
 * target.
 */
async function locateCopy(copyPath: string): Promise<string> {
  if (await isSymbolicLink(copyPath)) {
    try {
      const target = await realpath(copyPath);
      if (await isFile(path.join(target, "SKILL.md"))) {
        return target;
      }
    } catch {
      // A dangling link is replaced like a missing copy.
    }
    return path.join(
      await resolveExisting(path.dirname(copyPath)),
      path.basename(copyPath),
    );
  }
  return resolveExisting(copyPath);
}

/** `target` with every symbolic link followed, as far as the path
 *  exists on disk. */
async function resolveExisting(target: string): Promise<string> {
  const absolute = path.resolve(target);
  try {
    return await realpath(absolute);
  } catch {
    const parent = path.dirname(absolute);
    if (parent === absolute) {
      return absolute;
    }
    return path.join(await resolveExisting(parent), path.basename(absolute));
  }
}

async function isSymbolicLink(target: string): Promise<boolean> {
  try {
    return (await lstat(target)).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Tells whether a link moved the copy of `skill` in harness directory
 *  `dir` into a package manager's files: under a node_modules
 *  directory within the project, or inside an installed source
 *  package. When the project is itself inside that package, only the
 *  package's skills directory counts. */
async function linkedIntoPackageTest(
  projectRoot: string,
  packages: readonly InstalledSourcePackage[],
): Promise<LinkedIntoPackage> {
  const realRoot = await resolveExisting(projectRoot);
  const protectedDirs: string[] = [];
  for (const dir of packages.flatMap((installed) => installed.dirs)) {
    const packageDir = await resolveExisting(dir);
    protectedDirs.push(
      isSameOrInside(realRoot, packageDir)
        ? path.join(packageDir, PACKAGE_SKILLS_DIR)
        : packageDir,
    );
  }
  return async (copyDir, dir, skill) =>
    (protectedDirs.some((protectedDir) =>
      isSameOrInside(copyDir, protectedDir),
    ) ||
      (isSameOrInside(copyDir, realRoot) &&
        path
          .relative(realRoot, copyDir)
          .split(path.sep)
          .includes("node_modules"))) &&
    (await reachedThroughLink(projectRoot, path.join(dir, skill)));
}

type LinkedIntoPackage = (
  copyDir: string,
  dir: string,
  skill: string,
) => Promise<boolean>;

/** Whether any directory on `relativePath` below `projectRoot` is a
 *  symbolic link. */
async function reachedThroughLink(
  projectRoot: string,
  relativePath: string,
): Promise<boolean> {
  let current = projectRoot;
  for (const part of relativePath.split(path.sep)) {
    current = path.join(current, part);
    if (await isSymbolicLink(current)) {
      return true;
    }
  }
  return false;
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

/** The real directories that a symbolic link at any agent's harness
 *  directory, or at one of its parents, points to. */
export async function harnessLinkTargets(
  projectRoot: string,
): Promise<Set<string>> {
  const targets = new Set<string>();
  for (const dir of Object.values(AGENT_SKILL_DIRS)) {
    for (
      let current: string = dir;
      current !== "." && current !== "";
      current = path.dirname(current)
    ) {
      const candidate = path.join(projectRoot, current);
      try {
        if ((await lstat(candidate)).isSymbolicLink()) {
          targets.add(await realpath(candidate));
        }
      } catch {
        // A missing or dangling path protects nothing.
      }
    }
  }
  return targets;
}

const SKILL_STAGING_NAME_RE =
  /^\.prisma-skill-staging\.[^/\\]+\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

/** Staging directories written by `replaceTree` while swapping a skill copy. */
export function isSkillStagingName(name: string): boolean {
  return SKILL_STAGING_NAME_RE.test(name);
}

/** The subdirectories of `dir` that hold a SKILL.md. */
async function skillDirectories(dir: string): Promise<string[]> {
  let entries: string[];
  try {
    entries = (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && !isSkillStagingName(entry.name))
      .map((entry) => entry.name);
  } catch {
    return [];
  }

  const skills: string[] = [];
  for (const name of entries.sort()) {
    if (await isFile(path.join(dir, name, "SKILL.md"))) {
      skills.push(name);
    }
  }
  return skills;
}

async function isFile(target: string): Promise<boolean> {
  try {
    return (await stat(target)).isFile();
  } catch {
    return false;
  }
}
