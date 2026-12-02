// biome-ignore-all lint/performance/noAwaitInLoops: one skill tree is written at a time, in order; how an interrupted or concurrent write can end is described at replaceTree.
import { randomUUID } from "node:crypto";
import {
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import {
  harnessLinkTargets,
  type InstalledSourcePackage,
  isSkillStagingName,
  type SkillsStatus,
  type SkillTarget,
} from "./status";

export interface SyncedSkill {
  readonly skill: string;
  readonly library: string;
  readonly version: string;
  /** Harness directories written, relative to the project root. */
  readonly dirs: readonly string[];
}

export interface PrunedSkill {
  readonly skill: string;
  readonly library: string | null;
  readonly dirs: readonly string[];
}

/** A target directory sync would have written, except it holds a
 *  SKILL.md this CLI does not manage — unstamped, unreadable, or
 *  stamped by a package outside the allowlist — or lies, through a
 *  link, in a package's files. */
export interface RefusedSkill {
  readonly skill: string;
  readonly dirs: readonly string[];
}

export interface SyncOutcome {
  readonly projectRoot: string;
  readonly packages: readonly InstalledSourcePackage[];
  /** Every skill name the installed packages ship, whether or not this
   *  run wrote it. Empty while packages are installed means those
   *  versions ship no skills. */
  readonly skills: readonly string[];
  readonly synced: readonly SyncedSkill[];
  readonly pruned: readonly PrunedSkill[];
  readonly refused: readonly RefusedSkill[];
  readonly checkDisabled: boolean;
}

/**
 * Brings the harness skill directories in line with the installed
 * source packages and the configured agents: copies each skill tree
 * whose stamp does not match the package it came from, and removes
 * copies whose source package is gone or whose agent the config no
 * longer names. A target directory that exists but is not this CLI's
 * copy is refused, never replaced. Doing nothing is the normal outcome
 * and is not an error.
 */
export async function syncSkills(status: SkillsStatus): Promise<SyncOutcome> {
  const synced: SyncedSkill[] = [];
  const refused: RefusedSkill[] = [];
  for (const skill of status.skills) {
    const targets = skill.targets.filter(
      (target) => target.state === "stale" || target.state === "absent",
    );
    const refusedDirs = skill.targets
      .filter((target) => target.state === "unmanaged")
      .map((target) => target.dir);
    if (refusedDirs.length > 0) {
      refused.push({ skill: skill.skill, dirs: refusedDirs });
    }
    // Older CLI versions wrote a `*` .gitignore into their copies; a
    // copy that is already current never gets rewritten, so the stray
    // file is removed here. Only the exact file the old CLI wrote is
    // removed — one the user authored stays.
    for (const target of skill.targets) {
      if (target.state === "synced") {
        await removeOldCliGitignore(path.join(target.copyDir, ".gitignore"));
      }
    }
    if (targets.length === 0) {
      continue;
    }
    synced.push({
      skill: skill.skill,
      library: skill.library,
      version: skill.version,
      dirs: await writeCopies(skill.sourceDir, targets),
    });
  }

  const pruned = await pruneOrphans(status);

  return {
    projectRoot: status.projectRoot,
    packages: status.packages,
    skills: status.skills.map((skill) => skill.skill),
    synced,
    pruned,
    refused,
    checkDisabled: status.checkDisabled,
  };
}

async function pruneOrphans(status: SkillsStatus): Promise<PrunedSkill[]> {
  if (status.orphans.length === 0) {
    return [];
  }
  const linkTargets = await harnessLinkTargets(status.projectRoot);
  const pruned: PrunedSkill[] = [];
  for (const orphan of status.orphans) {
    for (const dir of orphan.dirs) {
      await rm(path.join(status.projectRoot, dir, orphan.skill), {
        recursive: true,
        force: true,
      });
      await removeEmptyHarnessDirs(status.projectRoot, dir, linkTargets);
    }
    pruned.push({
      skill: orphan.skill,
      library: orphan.library,
      dirs: orphan.dirs,
    });
  }
  return pruned;
}

/**
 * A harness directory this CLI emptied by removing its last copy is
 * removed too, and so is its parent (`.claude/skills`, then `.claude`),
 * so opting an agent out leaves nothing behind. `rmdir` refuses a
 * directory holding anything else, which is exactly the user's file
 * that must stay. A directory a harness path links to stays too, so
 * the link is not left dangling.
 */
async function removeEmptyHarnessDirs(
  projectRoot: string,
  dir: string,
  linkTargets: ReadonlySet<string>,
): Promise<void> {
  for (
    let current = dir;
    current !== "." && current !== "";
    current = path.dirname(current)
  ) {
    const target = path.join(projectRoot, current);
    try {
      if (linkTargets.has(await realpath(target))) {
        return;
      }
      await rmdir(target);
    } catch {
      return;
    }
  }
}

const OLD_CLI_GITIGNORE = /^\*\r?\n?$/;

async function removeOldCliGitignore(file: string): Promise<void> {
  let content: string;
  try {
    content = await readFile(file, "utf8");
  } catch {
    return;
  }
  if (OLD_CLI_GITIGNORE.test(content)) {
    await rm(file, { force: true });
  }
}

/** Writes the skill once per directory on disk, keeping a link to a
 *  copy as a link. Returns the harness directories written. */
export async function writeCopies(
  sourceDir: string,
  targets: readonly SkillTarget[],
): Promise<string[]> {
  const written = new Set<string>();
  for (const target of targets) {
    if (!written.has(target.copyDir)) {
      await replaceTree(sourceDir, target.copyDir);
      written.add(target.copyDir);
    }
  }
  return targets.map((target) => target.dir);
}

/**
 * Copies a skill tree over whatever is at the destination, so a skill
 * that lost a reference file between versions does not keep the stale
 * one. Files are read and written rather than handed to `fs.cp`,
 * because under Yarn PnP the source lives inside a zip and only the
 * patched read path can see it.
 *
 * This is not the only writer: every workspace member's postinstall
 * hook syncs the same workspace root, and package managers run those
 * hooks in parallel. The runs write identical content, so the copy
 * normally ends complete. A run can fail when another removes the tree
 * it is writing, which the hook's `|| exit 0` hides; in a rare
 * interleaving that removal can also take a reference file another run
 * already wrote, leaving a copy whose SKILL.md reads as current until
 * the next version change rewrites it. An interrupted run leaves the
 * same kind of partial copy: one without its SKILL.md reads as absent
 * and the next sync rewrites it; one with it reads as current.
 */
const STALE_STAGING_AGE_MS = 5 * 60 * 1000;

async function replaceTree(source: string, destination: string): Promise<void> {
  const parent = path.dirname(destination);
  const staging = path.join(
    parent,
    `.prisma-skill-staging.${path.basename(destination)}.${randomUUID()}.tmp`,
  );
  try {
    await copyTree(source, staging);
    await rm(destination, { recursive: true, force: true });
    await rename(staging, destination);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  await sweepStaleStagingDirs(parent);
}

async function sweepStaleStagingDirs(parent: string): Promise<void> {
  const entries = await readdir(parent, { withFileTypes: true }).catch(
    () => [],
  );
  const cutoff = Date.now() - STALE_STAGING_AGE_MS;
  for (const entry of entries) {
    if (!entry.isDirectory() || !isSkillStagingName(entry.name)) {
      continue;
    }
    const candidate = path.join(parent, entry.name);
    const info = await stat(candidate).catch(() => null);
    if (info && info.mtimeMs < cutoff) {
      await rm(candidate, { recursive: true, force: true }).catch(() => {});
    }
  }
}

async function copyTree(source: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      await copyTree(from, to);
      continue;
    }
    if (entry.isFile() || entry.isSymbolicLink()) {
      await writeFile(to, await readFile(from));
    }
  }
}
