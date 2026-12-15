// biome-ignore-all lint/performance/noAwaitInLoops: each fixture step and each assertion reads the filesystem the previous one wrote.
/**
 * `skills sync` and `skills list` against real project fixtures: the
 * layouts npm and pnpm produce, a workspace with two members, and every
 * state a copy can be in.
 */

import {
  chmod,
  lstat,
  mkdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { realpathOr } from "@prisma/cli-engine";
import { createTestCli } from "@prisma/cli-engine/testing";
import { describe, expect, it } from "vitest";
import { skillsCommandFamily } from "../src/commands/skills/family";
import type {
  SkillsListResult,
  SkillsSyncResult,
} from "../src/commands/skills/results";
import {
  type AgentName,
  agentSkillDirs,
  DEFAULT_AGENTS,
} from "../src/lib/skills/allowlist";
import { printedResult } from "./helpers/printed-result";
import {
  installPackage,
  isolateModuleResolution,
  makeProjectRoot,
  seedSyncedSkill,
  writeConfigFile,
  writeMember,
  writeSkillTree,
  writeWorkspaceConfig,
} from "./helpers/skills-fixture";
import { mountsFor } from "./service-testkit";

const SKILLS_COMMANDS = mountsFor(["skills"]);
const HARNESS_SKILL_DIRS = agentSkillDirs(DEFAULT_AGENTS);

isolateModuleResolution();

function makeCli() {
  return createTestCli({
    commandFamilies: [skillsCommandFamily],
    commands: SKILLS_COMMANDS,
    groups: { skills: { brief: "Keep Prisma agent skills current" } },
    now: () => new Date(0),
  });
}

async function runSync(
  cwd: string,
  argv: readonly string[] = [],
): Promise<{ exitCode: number; result: SkillsSyncResult }> {
  const run = await makeCli().run(["skills", "sync", ...argv], { cwd });
  return {
    exitCode: run.exitCode,
    result: run.presented?.data as SkillsSyncResult,
  };
}

async function runList(
  cwd: string,
  argv: readonly string[] = [],
): Promise<{ exitCode: number; result: SkillsListResult }> {
  const run = await makeCli().run(["skills", "list", ...argv], { cwd });
  return {
    exitCode: run.exitCode,
    result: run.presented?.data as SkillsListResult,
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

const STAMP = /library_version:\s*(\S+)/;

async function stampOf(
  root: string,
  harnessDir: string,
  skill: string,
): Promise<string | null> {
  try {
    const source = await readFile(
      path.join(root, harnessDir, skill, "SKILL.md"),
      "utf8",
    );
    return STAMP.exec(source)?.[1] ?? null;
  } catch {
    return null;
  }
}

describe("skills sync", () => {
  it("installs a skill into every harness directory from an npm layout", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });

    const { exitCode, result } = await runSync(root);

    expect(exitCode).toBe(0);
    expect(result.synced).toEqual([
      {
        skill: "prisma-8",
        library: "@prisma/orm-postgres",
        version: "8.1.0",
        dirs: [...HARNESS_SKILL_DIRS],
      },
    ]);
    for (const dir of HARNESS_SKILL_DIRS) {
      expect(await stampOf(root, dir, "prisma-8")).toBe("8.1.0");
      // The whole tree travels, not just the SKILL.md the harness indexes.
      expect(
        await exists(
          path.join(root, dir, "prisma-8", "references", "usage.md"),
        ),
      ).toBe(true);
    }
  });

  it("writes no .gitignore into the copies, and removes one an older CLI wrote", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    // What a sync from an older CLI version left behind.
    await seedSyncedSkill(root, ".claude/skills", {
      skill: "prisma-8",
      library: "@prisma/orm-postgres",
      version: "8.0.0",
    });
    await writeFile(
      path.join(root, ".claude/skills", "prisma-8", ".gitignore"),
      "*\n",
      "utf8",
    );

    await runSync(root);

    for (const dir of HARNESS_SKILL_DIRS) {
      expect(await exists(path.join(root, dir, "prisma-8", ".gitignore"))).toBe(
        false,
      );
    }
    const list = await runList(root);
    expect(list.result.upToDate).toBe(true);
    expect(list.result.orphaned).toEqual([]);
  });

  it("never touches package.json and suggests no follow-up", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    const manifestBefore = await readFile(
      path.join(root, "package.json"),
      "utf8",
    );

    const run = await makeCli().run(["skills", "sync"], { cwd: root });

    expect(run.presented?.presentation.next).toEqual([]);
    expect(await readFile(path.join(root, "package.json"), "utf8")).toBe(
      manifestBefore,
    );
  });

  it("prints no null in --json, where a pruned copy names no package", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.2.0",
      skills: ["prisma-8"],
    });

    const run = await makeCli().run(["skills", "sync", "--json"], {
      cwd: root,
    });

    expect(run.exitCode).toBe(0);
    expect(printedResult(run.stdout).synced).not.toHaveLength(0);
  });

  it("resolves a package pnpm installed as a link into its store", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/composer",
      version: "0.12.0",
      skills: ["prisma-composer"],
      layout: "pnpm",
    });

    const { exitCode, result } = await runSync(root);

    expect(exitCode).toBe(0);
    expect(result.synced.map((skill) => skill.skill)).toEqual([
      "prisma-composer",
    ]);
    expect(await stampOf(root, ".claude/skills", "prisma-composer")).toBe(
      "0.12.0",
    );
  });

  it("replaces a stale copy and reports the directories it wrote", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.2.0",
      skills: ["prisma-8"],
    });
    for (const dir of HARNESS_SKILL_DIRS) {
      await seedSyncedSkill(root, dir, {
        skill: "prisma-8",
        library: "@prisma/orm-postgres",
        version: "8.0.0",
      });
    }
    // A file the old version shipped and the new one does not.
    const retired = path.join(
      root,
      ".claude/skills",
      "prisma-8",
      "references",
      "retired.md",
    );
    await writeFile(retired, "# gone in 8.2.0\n", "utf8");

    const { exitCode, result } = await runSync(root);

    expect(exitCode).toBe(0);
    expect(result.synced[0]?.dirs).toEqual([...HARNESS_SKILL_DIRS]);
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.2.0");
    expect(await exists(retired)).toBe(false);
  });

  it("does nothing and exits 0 when every copy is current", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    await runSync(root);

    const { exitCode, result } = await runSync(root);

    expect(exitCode).toBe(0);
    expect(result.synced).toEqual([]);
    expect(result.pruned).toEqual([]);
  });

  it("exits 0 when no allowlisted package is installed", async () => {
    const root = await makeProjectRoot();

    const { exitCode, result } = await runSync(root);

    expect(exitCode).toBe(0);
    expect(result.packages).toEqual([]);
    expect(result.skills).toEqual([]);
    expect(result.synced).toEqual([]);
  });

  it("says the installed packages ship no skills instead of claiming up to date", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "6.9.0",
    });

    const run = await makeCli().run(["skills", "sync"], {
      cwd: root,
      isTty: { stdout: true, stderr: true },
    });
    const result = run.presented?.data as SkillsSyncResult;

    expect(run.exitCode).toBe(0);
    expect(result.packages.map((pkg) => pkg.package)).toEqual([
      "@prisma/orm-postgres",
    ]);
    expect(result.skills).toEqual([]);
    expect(result.synced).toEqual([]);
    expect(run.stderr).toContain(
      "No Prisma dependencies in your project ship agent skills to sync.",
    );
    expect(run.stderr).not.toContain("up to date");
  });

  it("keeps the up-to-date summary while any installed package ships skills", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    await installPackage(root, {
      name: "@prisma/composer",
      version: "0.11.0",
    });
    await runSync(root);

    const run = await makeCli().run(["skills", "sync"], {
      cwd: root,
      isTty: { stdout: true, stderr: true },
    });
    const result = run.presented?.data as SkillsSyncResult;

    expect(run.exitCode).toBe(0);
    expect(result.skills).toEqual(["prisma-8"]);
    expect(run.stderr).toContain("Agent skills are up to date.");
  });

  it("removes a copy whose source package is gone, and nothing else", async () => {
    const root = await makeProjectRoot();
    await seedSyncedSkill(root, ".claude/skills", {
      skill: "prisma-8",
      library: "@prisma/orm-postgres",
      version: "8.1.0",
    });
    await writeSkillTree(path.join(root, ".claude/skills", "someone-elses"), {
      skill: "someone-elses",
      library: "@acme/toolkit",
      version: "1.0.0",
    });

    const { exitCode, result } = await runSync(root);

    expect(exitCode).toBe(0);
    expect(result.pruned).toEqual([
      {
        skill: "prisma-8",
        library: "@prisma/orm-postgres",
        dirs: [".claude/skills"],
      },
    ]);
    expect(await exists(path.join(root, ".claude/skills", "prisma-8"))).toBe(
      false,
    );
    expect(
      await exists(path.join(root, ".claude/skills", "someone-elses")),
    ).toBe(true);
  });

  it("summarizes a prune-only run as removal, not as an empty state", async () => {
    const root = await makeProjectRoot();
    await seedSyncedSkill(root, ".claude/skills", {
      skill: "prisma-8",
      library: "@prisma/orm-postgres",
      version: "8.1.0",
    });

    const run = await makeCli().run(["skills", "sync"], {
      cwd: root,
      isTty: { stdout: true, stderr: true },
    });

    expect(run.exitCode).toBe(0);
    expect(run.stderr).toContain("Removed 1 skill.");
    expect(run.stderr).not.toContain("are installed");
    expect(run.stderr).not.toContain("ship agent skills");
  });

  it("keeps a skill still shipped by another installed package", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-sqlite",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    await seedSyncedSkill(root, ".claude/skills", {
      skill: "prisma-8",
      library: "@prisma/orm-postgres",
      version: "8.1.0",
    });

    const { result } = await runSync(root);

    expect(result.pruned).toEqual([]);
    expect(await exists(path.join(root, ".claude/skills", "prisma-8"))).toBe(
      true,
    );
  });

  it("installs the highest version two workspace members pin, and warns", async () => {
    const root = await makeProjectRoot();
    await writeWorkspaceConfig(root, ["apps/*"]);
    await writeMember(root, "apps/web");
    await writeMember(root, "apps/api");
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
      member: "apps/web",
    });
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.3.0",
      skills: ["prisma-8"],
      member: "apps/api",
    });

    const run = await makeCli().run(["skills", "sync"], {
      cwd: root,
      isTty: { stdout: true, stderr: true },
    });
    const result = run.presented?.data as SkillsSyncResult;

    expect(run.exitCode).toBe(0);
    expect(result.packages).toEqual([
      {
        package: "@prisma/orm-postgres",
        version: "8.3.0",
        conflictingVersions: ["8.1.0", "8.3.0"],
      },
    ]);
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.3.0");
    expect(run.stderr).toContain(
      "Workspace members install different versions of @prisma/orm-postgres (8.1.0, 8.3.0); the skills for 8.3.0 were installed.",
    );
  });

  it("syncs into the workspace root when run inside a workspace member", async () => {
    const root = await makeProjectRoot();
    await writeWorkspaceConfig(root, ["apps/*"]);
    await writeMember(root, "apps/web");
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
      member: "apps/web",
    });
    const member = path.join(root, "apps/web");
    const nested = path.join(member, "src");
    await mkdir(nested, { recursive: true });

    const { exitCode, result } = await runSync(nested);

    expect(exitCode).toBe(0);
    expect(result.projectRoot).toBe(root);
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.1.0");
    expect(await exists(path.join(member, ".claude"))).toBe(false);
    expect(await exists(path.join(nested, ".claude"))).toBe(false);
  });

  it("reads the workspace root's skills config from a member whose own config ends the chain", async () => {
    const root = await makeProjectRoot();
    await writeWorkspaceConfig(root, ["apps/*"]);
    await writeMember(root, "apps/web");
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
      member: "apps/web",
    });
    await writeConfigFile(root, { skills: { agents: ["claude"] } });
    const member = path.join(root, "apps/web");
    await writeConfigFile(member, {
      parent: false,
      skills: { agents: ["cursor"] },
    });

    const sync = await runSync(member);
    const list = await runList(member);

    expect(sync.exitCode).toBe(0);
    expect(sync.result.agents).toEqual(["claude"]);
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.1.0");
    expect(await exists(path.join(root, ".cursor"))).toBe(false);
    expect(list.result.projectRoot).toBe(root);
    expect(list.result.upToDate).toBe(true);
  });

  it("fails in a member when the workspace root's skills section is invalid", async () => {
    const root = await makeProjectRoot();
    await writeWorkspaceConfig(root, ["apps/*"]);
    await writeMember(root, "apps/web");
    await writeConfigFile(root, { skills: { agents: ["nobody"] } });

    const run = await makeCli().run(["skills", "sync", "--json"], {
      cwd: path.join(root, "apps/web"),
    });

    expect(run.exitCode).not.toBe(0);
    expect(run.stdout).toContain("SKILLS.CONFIG_INVALID");
    expect(await exists(path.join(root, ".claude"))).toBe(false);
  });

  it("writes the opt-out at the workspace root when run inside a member", async () => {
    const root = await makeProjectRoot();
    await writeWorkspaceConfig(root, ["apps/*"]);
    await writeMember(root, "apps/web");
    const member = path.join(root, "apps/web");

    const { exitCode } = await runSync(member, ["--disable"]);

    expect(exitCode).toBe(0);
    expect(await exists(path.join(root, ".prisma", "skills.json"))).toBe(true);
    expect(await exists(path.join(member, ".prisma"))).toBe(false);
  });

  it("warns that a member's own skills section has no effect, naming the root config", async () => {
    const root = await makeProjectRoot();
    await writeWorkspaceConfig(root, ["apps/*"]);
    await writeMember(root, "apps/web");
    await writeConfigFile(root, { skills: { agents: ["claude"] } });
    const cli = createTestCli({
      commandFamilies: [skillsCommandFamily],
      commands: SKILLS_COMMANDS,
      groups: { skills: { brief: "Keep Prisma agent skills current" } },
      config: { skills: { agents: ["cursor"] } },
      now: () => new Date(0),
    });

    for (const command of ["sync", "list"]) {
      const run = await cli.run(["skills", command], {
        cwd: path.join(root, "apps/web"),
      });
      const ignored = (run.presented?.diagnostics ?? []).filter(
        (diagnostic) => diagnostic.code === "SKILLS.MEMBER_CONFIG_IGNORED",
      );

      expect(run.exitCode).toBe(0);
      expect(ignored.map((diagnostic) => diagnostic.summary)).toEqual([
        expect.stringContaining(
          path.join(root, "apps/web", "prisma.config.ts"),
        ),
      ]);
      expect(ignored[0]?.nextActions[0]?.label).toBe(
        `Move the skills section to ${path.join(realpathOr(root), "prisma.config.ts")}.`,
      );
    }
  });

  describe("what an earlier CLI left in a workspace member", () => {
    async function makeMemberWithLeftovers(): Promise<{
      root: string;
      member: string;
    }> {
      const root = await makeProjectRoot();
      await writeWorkspaceConfig(root, ["apps/*"]);
      await writeMember(root, "apps/web");
      const member = path.join(root, "apps/web");
      await installPackage(root, {
        name: "@prisma/orm-postgres",
        version: "8.1.0",
        skills: ["prisma-8"],
        member: "apps/web",
      });
      await seedSyncedSkill(member, ".claude/skills", {
        skill: "prisma-8",
        library: "@prisma/orm-postgres",
        version: "8.0.0",
      });
      await writeSkillTree(path.join(member, ".claude/skills", "mine"), {
        skill: "mine",
        library: "@acme/not-prisma",
        version: "1.0.0",
      });
      await mkdir(path.join(member, ".prisma"), { recursive: true });
      await writeFile(
        path.join(member, ".prisma", "skills.json"),
        `${JSON.stringify({ check: false })}\n`,
        "utf8",
      );
      await writeFile(
        path.join(member, "package.json"),
        `${JSON.stringify({ name: "web", scripts: { postinstall: "prisma skills sync || exit 0" } })}\n`,
        "utf8",
      );
      return { root, member };
    }

    function leftoverSummaries(run: {
      presented?: {
        diagnostics?: readonly { code: string; summary: string }[];
      };
    }): string[] {
      return (run.presented?.diagnostics ?? [])
        .filter((diagnostic) => diagnostic.code === "SKILLS.MEMBER_LEFTOVER")
        .map((diagnostic) => diagnostic.summary);
    }

    it.each([
      "list",
      "sync",
    ])("skills %s reports the stamped copies, the opt-out and the hook, and removes nothing", async (command) => {
      const { member } = await makeMemberWithLeftovers();

      const run = await makeCli().run(["skills", command], { cwd: member });

      expect(run.exitCode).toBe(0);
      expect(leftoverSummaries(run)).toEqual([
        expect.stringContaining(
          `The skill copy ${path.join(member, ".claude/skills", "prisma-8")}`,
        ),
        expect.stringContaining(path.join(member, ".prisma", "skills.json")),
        expect.stringContaining(path.join(member, "package.json")),
      ]);
      expect(await stampOf(member, ".claude/skills", "prisma-8")).toBe("8.0.0");
      expect(await exists(path.join(member, ".claude/skills", "mine"))).toBe(
        true,
      );
      expect(await exists(path.join(member, ".prisma", "skills.json"))).toBe(
        true,
      );
    });

    it("leaves the root's copies alone when the member's agent directory links to them", async () => {
      const { root, member } = await makeMemberWithLeftovers();
      await runSync(root);
      await rm(path.join(member, ".claude"), { recursive: true });
      await symlink(path.join(root, ".claude"), path.join(member, ".claude"));

      for (const command of ["list", "sync"]) {
        const run = await makeCli().run(["skills", command], { cwd: member });

        expect(run.exitCode).toBe(0);
        expect(
          leftoverSummaries(run).filter((summary) =>
            summary.includes("skill cop"),
          ),
        ).toEqual([]);
      }
      expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.1.0");
    });
  });

  it("anchors at the directory it runs in when no workspace declares it a member", async () => {
    const root = await makeProjectRoot();
    await writeWorkspaceConfig(root, ["apps/*"]);
    const tools = path.join(root, "tools");
    await mkdir(tools, { recursive: true });
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    const outside = await makeProjectRoot();
    const nested = path.join(outside, "packages", "db");
    await mkdir(nested, { recursive: true });
    await installPackage(outside, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });

    const inTools = await runSync(tools);
    const inNested = await runSync(nested);

    expect(inTools.result.projectRoot).toBe(tools);
    expect(await stampOf(tools, ".claude/skills", "prisma-8")).toBe("8.1.0");
    expect(await exists(path.join(root, ".claude"))).toBe(false);
    expect(inNested.result.projectRoot).toBe(nested);
    expect(await stampOf(nested, ".claude/skills", "prisma-8")).toBe("8.1.0");
    expect(await exists(path.join(outside, ".claude"))).toBe(false);
  });

  it("syncs into the workspace root from a member of a workspace reached through a symbolic link", async () => {
    const root = await makeProjectRoot();
    await writeWorkspaceConfig(root, ["apps/*"]);
    await writeMember(root, "apps/web");
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
      member: "apps/web",
    });
    const linkParent = await makeProjectRoot();
    const linkedRoot = path.join(linkParent, "checkout");
    await symlink(root, linkedRoot, "dir");

    const { result } = await runSync(path.join(linkedRoot, "apps", "web"));

    expect(result.projectRoot).toBe(linkedRoot);
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.1.0");
    expect(await exists(path.join(root, "apps", "web", ".claude"))).toBe(false);
  });

  it("anchors at a member directory that is itself a symbolic link, which the workspace globs do not list", async () => {
    const root = await makeProjectRoot();
    await writeWorkspaceConfig(root, ["apps/*"]);
    const elsewhere = await makeProjectRoot();
    await mkdir(path.join(root, "apps"), { recursive: true });
    const linkedMember = path.join(root, "apps", "web");
    await symlink(elsewhere, linkedMember, "dir");

    const { result } = await runSync(linkedMember);

    expect(result.projectRoot).toBe(linkedMember);
  });

  it("syncs from a bun layout: package.json workspaces, a bun lockfile, plain node_modules", async () => {
    const root = await makeProjectRoot();
    await rm(path.join(root, "package.json"));
    await writeFile(
      path.join(root, "package.json"),
      `${JSON.stringify({ name: "bun-root", workspaces: ["apps/*"] })}\n`,
      "utf8",
    );
    await writeFile(path.join(root, "bun.lock"), "{}\n", "utf8");
    await writeMember(root, "apps/web");
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
      member: "apps/web",
    });

    const { exitCode, result } = await runSync(root);

    expect(exitCode).toBe(0);
    expect(result.packages).toEqual([
      {
        package: "@prisma/orm-postgres",
        version: "8.1.0",
        conflictingVersions: [],
      },
    ]);
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.1.0");
  });

  it("writes only the directories the config's agents list names", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    const cli = createTestCli({
      commandFamilies: [skillsCommandFamily],
      commands: SKILLS_COMMANDS,
      groups: { skills: { brief: "Keep Prisma agent skills current" } },
      config: { skills: { agents: ["claude", "cursor"] } },
      now: () => new Date(0),
    });

    const run = await cli.run(["skills", "sync"], { cwd: root });
    const result = run.presented?.data as SkillsSyncResult;

    expect(run.exitCode).toBe(0);
    expect(result.synced[0]?.dirs).toEqual([
      ".claude/skills",
      ".cursor/skills",
    ]);
    expect(await exists(path.join(root, ".agents"))).toBe(false);
    expect(await exists(path.join(root, ".devin"))).toBe(false);

    const list = await cli.run(["skills", "list"], { cwd: root });
    const listed = list.presented?.data as SkillsListResult;
    expect(listed.skills[0]?.targets.map((target) => target.dir)).toEqual([
      ".claude/skills",
      ".cursor/skills",
    ]);
    expect(listed.upToDate).toBe(true);
  });

  it("does nothing under agents: [] and says no agents are configured", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    const cli = createTestCli({
      commandFamilies: [skillsCommandFamily],
      commands: SKILLS_COMMANDS,
      groups: { skills: { brief: "Keep Prisma agent skills current" } },
      config: { skills: { agents: [] } },
      now: () => new Date(0),
    });

    const run = await cli.run(["skills", "sync"], {
      cwd: root,
      isTty: { stdout: true, stderr: true },
    });
    const result = run.presented?.data as SkillsSyncResult;

    expect(run.exitCode).toBe(0);
    expect(result.agents).toEqual([]);
    expect(result.synced).toEqual([]);
    expect(result.pruned).toEqual([]);
    expect(run.stderr).toContain(
      "No agents are configured to sync skills for.",
    );
    expect(run.stderr).not.toContain("up to date");
    for (const dir of HARNESS_SKILL_DIRS) {
      expect(await exists(path.join(root, dir))).toBe(false);
    }
  });

  it("removes the copies in directories the config no longer names", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    await runSync(root);
    const cli = createTestCli({
      commandFamilies: [skillsCommandFamily],
      commands: SKILLS_COMMANDS,
      groups: { skills: { brief: "Keep Prisma agent skills current" } },
      config: { skills: { agents: ["claude"] } },
      now: () => new Date(0),
    });

    const run = await cli.run(["skills", "sync"], { cwd: root });
    const result = run.presented?.data as SkillsSyncResult;

    expect(run.exitCode).toBe(0);
    expect(result.synced).toEqual([]);
    expect(result.pruned).toEqual([
      {
        skill: "prisma-8",
        library: "@prisma/orm-postgres",
        dirs: [".cursor/skills", ".agents/skills", ".devin/skills"],
      },
    ]);
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.1.0");
    for (const dir of [".cursor", ".agents", ".devin"]) {
      expect(await exists(path.join(root, dir))).toBe(false);
    }
  });

  it("removes every copy under agents: [] and reports the removal", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    await runSync(root);
    const cli = createTestCli({
      commandFamilies: [skillsCommandFamily],
      commands: SKILLS_COMMANDS,
      groups: { skills: { brief: "Keep Prisma agent skills current" } },
      config: { skills: { agents: [] } },
      now: () => new Date(0),
    });

    const run = await cli.run(["skills", "sync"], {
      cwd: root,
      isTty: { stdout: true, stderr: true },
    });
    const result = run.presented?.data as SkillsSyncResult;

    expect(run.exitCode).toBe(0);
    expect(result.agents).toEqual([]);
    expect(result.pruned).toEqual([
      {
        skill: "prisma-8",
        library: "@prisma/orm-postgres",
        dirs: [...HARNESS_SKILL_DIRS],
      },
    ]);
    expect(run.stderr).toContain("Removed 1 skill.");
    for (const dir of HARNESS_SKILL_DIRS) {
      expect(await exists(path.join(root, path.dirname(dir)))).toBe(false);
    }

    const again = await cli.run(["skills", "sync"], {
      cwd: root,
      isTty: { stdout: true, stderr: true },
    });
    expect((again.presented?.data as SkillsSyncResult).pruned).toEqual([]);
    expect(again.stderr).toContain(
      "No agents are configured to sync skills for.",
    );
  });

  it("leaves other files in a directory the config no longer names", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    await runSync(root);
    await writeSkillTree(path.join(root, ".cursor/skills", "team-skill"), {
      skill: "team-skill",
      library: "@acme/toolkit",
      version: "1.0.0",
    });
    await writeFile(path.join(root, ".agents", "notes.md"), "# mine\n", "utf8");
    const cli = createTestCli({
      commandFamilies: [skillsCommandFamily],
      commands: SKILLS_COMMANDS,
      groups: { skills: { brief: "Keep Prisma agent skills current" } },
      config: { skills: { agents: [] } },
      now: () => new Date(0),
    });

    const { exitCode } = await cli.run(["skills", "sync"], { cwd: root });

    expect(exitCode).toBe(0);
    expect(await exists(path.join(root, ".cursor/skills", "prisma-8"))).toBe(
      false,
    );
    expect(
      await exists(path.join(root, ".cursor/skills", "team-skill", "SKILL.md")),
    ).toBe(true);
    expect(await exists(path.join(root, ".agents/skills"))).toBe(false);
    expect(await exists(path.join(root, ".agents", "notes.md"))).toBe(true);
  });

  it("refuses a config naming an agent this CLI does not know", async () => {
    const root = await makeProjectRoot();
    const cli = createTestCli({
      commandFamilies: [skillsCommandFamily],
      commands: SKILLS_COMMANDS,
      groups: { skills: { brief: "Keep Prisma agent skills current" } },
      config: { skills: { agents: ["claude", "zed"] } },
      now: () => new Date(0),
    });

    const run = await cli.run(["skills", "sync"], {
      cwd: root,
      isTty: { stdout: true, stderr: true },
    });

    expect(run.exitCode).not.toBe(0);
    expect(run.stderr).toContain("'zed'");
    expect(run.stderr).toContain("claude, cursor, agents, devin");
  });

  it("persists the opt-out with --disable and lifts it with --enable", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });

    const disabled = await runSync(root, ["--disable"]);
    expect(disabled.exitCode).toBe(0);
    expect(disabled.result.checkDisabled).toBe(true);
    expect(
      JSON.parse(
        await readFile(path.join(root, ".prisma", "skills.json"), "utf8"),
      ),
    ).toEqual({ check: false });

    const enabled = await runSync(root, ["--enable"]);
    expect(enabled.result.checkDisabled).toBe(false);
  });

  it("reports the check as disabled when prisma.config.ts turns it off", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    const cli = createTestCli({
      commandFamilies: [skillsCommandFamily],
      commands: SKILLS_COMMANDS,
      groups: { skills: { brief: "Keep Prisma agent skills current" } },
      config: { skills: { check: false } },
      now: () => new Date(0),
    });

    const run = await cli.run(["skills", "sync"], { cwd: root });

    // The same answer `skills list` gives, from the same setting.
    expect((run.presented?.data as SkillsSyncResult).checkDisabled).toBe(true);
  });

  it("refuses --disable and --enable together", async () => {
    const root = await makeProjectRoot();

    const run = await makeCli().run(
      ["skills", "sync", "--disable", "--enable"],
      {
        cwd: root,
      },
    );

    expect(run.exitCode).not.toBe(0);
    expect(await exists(path.join(root, ".prisma", "skills.json"))).toBe(false);
  });

  it("still syncs while disabling, so the opt-out never leaves stale copies", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });

    const { result } = await runSync(root, ["--disable"]);

    expect(result.synced.map((skill) => skill.skill)).toEqual(["prisma-8"]);
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.1.0");
  });

  it("never installs a skill from a package outside the allowlist", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@acme/toolkit",
      version: "1.0.0",
      skills: ["acme-helper"],
    });

    const { result } = await runSync(root);

    expect(result.packages).toEqual([]);
    expect(result.synced).toEqual([]);
    for (const dir of HARNESS_SKILL_DIRS) {
      expect(await exists(path.join(root, dir, "acme-helper"))).toBe(false);
    }
  });
});

describe("skills list", () => {
  it("reports each harness directory's synced version and state", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.2.0",
      skills: ["prisma-8"],
    });
    await seedSyncedSkill(root, ".claude/skills", {
      skill: "prisma-8",
      library: "@prisma/orm-postgres",
      version: "8.0.0",
    });
    await seedSyncedSkill(root, ".cursor/skills", {
      skill: "prisma-8",
      library: "@prisma/orm-postgres",
      version: "8.2.0",
    });

    const { exitCode, result } = await runList(root);

    expect(exitCode).toBe(0);
    expect(result.upToDate).toBe(false);
    expect(result.skills[0]?.targets).toEqual([
      { dir: ".claude/skills", syncedVersion: "8.0.0", state: "stale" },
      { dir: ".cursor/skills", syncedVersion: "8.2.0", state: "synced" },
      { dir: ".agents/skills", syncedVersion: null, state: "absent" },
      { dir: ".devin/skills", syncedVersion: null, state: "absent" },
    ]);
    expect(result.checkDisabled).toBe(false);
  });

  it("leaves a target's absent synced version out of the JSON", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.2.0",
      skills: ["prisma-8"],
    });
    await seedSyncedSkill(root, ".claude/skills", {
      skill: "prisma-8",
      library: "@prisma/orm-postgres",
      version: "8.0.0",
    });

    const run = await makeCli().run(["skills", "list", "--json"], {
      cwd: root,
    });

    expect(run.stdout).not.toContain(":null");
    const targets = printedResult(run.stdout).skills[0]?.targets ?? [];
    expect(
      targets.find(
        (target: { dir: string }) => target.dir === ".agents/skills",
      ),
    ).toEqual({ dir: ".agents/skills", state: "absent" });
  });

  it("reports the project as up to date after a sync", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.2.0",
      skills: ["prisma-8"],
    });
    await runSync(root);

    const { result } = await runList(root);

    expect(result.upToDate).toBe(true);
    expect(result.orphaned).toEqual([]);
  });

  it("says no allowlisted package is installed when there are none", async () => {
    const root = await makeProjectRoot();

    const run = await makeCli().run(["skills", "list"], {
      cwd: root,
      isTty: { stdout: true, stderr: true },
    });
    const result = run.presented?.data as SkillsListResult;

    expect(run.exitCode).toBe(0);
    expect(result.packages).toEqual([]);
    expect(run.stderr).toContain(
      "No Prisma packages with agent skills are installed.",
    );
    expect(run.stderr).not.toContain("up to date");
  });

  it("says the installed packages ship no skills", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "6.9.0",
    });

    const run = await makeCli().run(["skills", "list"], {
      cwd: root,
      isTty: { stdout: true, stderr: true },
    });
    const result = run.presented?.data as SkillsListResult;

    expect(run.exitCode).toBe(0);
    expect(result.packages.map((pkg) => pkg.package)).toEqual([
      "@prisma/orm-postgres",
    ]);
    expect(result.skills).toEqual([]);
    expect(run.stderr).toContain(
      "No Prisma dependencies in your project ship agent skills.",
    );
    expect(run.stderr).not.toContain("up to date");
  });

  it("names copies waiting to be pruned", async () => {
    const root = await makeProjectRoot();
    await seedSyncedSkill(root, ".agents/skills", {
      skill: "prisma-composer",
      library: "@prisma/composer",
      version: "0.11.0",
    });

    const { result } = await runList(root);

    expect(result.orphaned).toEqual([
      {
        skill: "prisma-composer",
        library: "@prisma/composer",
        dirs: [".agents/skills"],
      },
    ]);
  });

  it("names copies in directories the config no longer names as orphaned", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    await runSync(root);
    const cli = createTestCli({
      commandFamilies: [skillsCommandFamily],
      commands: SKILLS_COMMANDS,
      groups: { skills: { brief: "Keep Prisma agent skills current" } },
      config: { skills: { agents: ["claude", "cursor"] } },
      now: () => new Date(0),
    });

    const run = await cli.run(["skills", "list"], { cwd: root });
    const result = run.presented?.data as SkillsListResult;

    expect(result.orphaned).toEqual([
      {
        skill: "prisma-8",
        library: "@prisma/orm-postgres",
        dirs: [".agents/skills", ".devin/skills"],
      },
    ]);
    expect(result.upToDate).toBe(true);
  });

  it("reports the check as disabled when prisma.config.ts turns it off", async () => {
    const root = await makeProjectRoot();
    const cli = createTestCli({
      commandFamilies: [skillsCommandFamily],
      commands: SKILLS_COMMANDS,
      groups: { skills: { brief: "Keep Prisma agent skills current" } },
      config: { skills: { check: false } },
      now: () => new Date(0),
    });

    const run = await cli.run(["skills", "list"], { cwd: root });

    expect((run.presented?.data as SkillsListResult).checkDisabled).toBe(true);
  });

  it("reports the empty configuration under agents: []", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    const cli = createTestCli({
      commandFamilies: [skillsCommandFamily],
      commands: SKILLS_COMMANDS,
      groups: { skills: { brief: "Keep Prisma agent skills current" } },
      config: { skills: { agents: [] } },
      now: () => new Date(0),
    });

    const run = await cli.run(["skills", "list"], {
      cwd: root,
      isTty: { stdout: true, stderr: true },
    });
    const result = run.presented?.data as SkillsListResult;

    expect(run.exitCode).toBe(0);
    expect(result.agents).toEqual([]);
    expect(result.skills.every((skill) => skill.targets.length === 0)).toBe(
      true,
    );
    expect(result.upToDate).toBe(true);
    expect(run.stderr).toContain(
      "No agents are configured to sync skills for.",
    );
  });

  it("reads nothing and changes nothing", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.2.0",
      skills: ["prisma-8"],
    });

    await runList(root);

    for (const dir of HARNESS_SKILL_DIRS) {
      expect(await exists(path.join(root, dir))).toBe(false);
    }
  });
});

describe("harness directories that already exist", () => {
  it("writes into a directory the harness created, leaving its other skills alone", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    await mkdir(path.join(root, ".claude/skills", "team-skill"), {
      recursive: true,
    });
    await writeFile(
      path.join(root, ".claude/skills", "team-skill", "SKILL.md"),
      "---\nname: team-skill\n---\n",
      "utf8",
    );

    await runSync(root);

    expect(
      await exists(path.join(root, ".claude/skills", "team-skill", "SKILL.md")),
    ).toBe(true);
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.1.0");
  });

  it("refuses to replace a user-authored skill that collides on name", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    const userSkill = path.join(root, ".claude/skills", "prisma-8");
    await mkdir(userSkill, { recursive: true });
    const content = "---\nname: prisma-8\n---\n\nMy own notes.\n";
    await writeFile(path.join(userSkill, "SKILL.md"), content, "utf8");

    const run = await makeCli().run(["skills", "sync"], {
      cwd: root,
      isTty: { stdout: true, stderr: true },
    });
    const result = run.presented?.data as SkillsSyncResult;

    expect(run.exitCode).toBe(0);
    expect(await readFile(path.join(userSkill, "SKILL.md"), "utf8")).toBe(
      content,
    );
    expect(result.refused).toEqual([
      { skill: "prisma-8", dirs: [".claude/skills"] },
    ]);
    expect(result.synced[0]?.dirs).toEqual([
      ".cursor/skills",
      ".agents/skills",
      ".devin/skills",
    ]);
    expect(run.stderr).toContain(
      ".claude/skills/prisma-8 is not managed by this CLI, so it was left untouched.",
    );
  });

  it("refuses to replace a colliding skill stamped by a package outside the allowlist", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    await seedSyncedSkill(root, ".claude/skills", {
      skill: "prisma-8",
      library: "@acme/toolkit",
      version: "1.0.0",
    });

    const run = await makeCli().run(["skills", "sync"], {
      cwd: root,
      isTty: { stdout: true, stderr: true },
    });
    const result = run.presented?.data as SkillsSyncResult;

    expect(run.exitCode).toBe(0);
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("1.0.0");
    expect(result.refused).toEqual([
      { skill: "prisma-8", dirs: [".claude/skills"] },
    ]);
    expect(run.stderr).toContain(
      ".claude/skills/prisma-8 is not managed by this CLI, so it was left untouched.",
    );

    // The refused directory does not keep the project reading as stale.
    const list = await runList(root);
    expect(list.result.upToDate).toBe(true);
    expect(list.result.skills[0]?.targets[0]).toEqual({
      dir: ".claude/skills",
      syncedVersion: "1.0.0",
      state: "unmanaged",
    });
  });

  it("never claims to be up to date while a directory is refused", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    const userSkill = path.join(root, ".claude/skills", "prisma-8");
    await mkdir(userSkill, { recursive: true });
    await writeFile(
      path.join(userSkill, "SKILL.md"),
      "---\nname: prisma-8\n---\n\nMy own notes.\n",
      "utf8",
    );
    await runSync(root);

    const run = await makeCli().run(["skills", "sync"], {
      cwd: root,
      isTty: { stdout: true, stderr: true },
    });
    const result = run.presented?.data as SkillsSyncResult;

    expect(result.synced).toEqual([]);
    expect(result.refused).toEqual([
      { skill: "prisma-8", dirs: [".claude/skills"] },
    ]);
    expect(run.stderr).toContain(
      "Agent skills are up to date; 1 directory is not managed by this CLI.",
    );
    expect(run.stderr).toContain("Unmanaged skill");

    const list = await makeCli().run(["skills", "list"], {
      cwd: root,
      isTty: { stdout: true, stderr: true },
    });
    expect(list.stderr).toContain(
      "Agent skills are up to date; 1 directory is not managed by this CLI.",
    );
  });

  it.skipIf(process.platform === "win32")(
    "refuses a SKILL.md that exists but cannot be read",
    async () => {
      const root = await makeProjectRoot();
      await installPackage(root, {
        name: "@prisma/orm-postgres",
        version: "8.1.0",
        skills: ["prisma-8"],
      });
      const userSkill = path.join(root, ".claude/skills", "prisma-8");
      await mkdir(userSkill, { recursive: true });
      const skillFile = path.join(userSkill, "SKILL.md");
      await writeFile(skillFile, "---\nname: prisma-8\n---\n\nMine.\n", "utf8");
      const notes = path.join(userSkill, "notes.md");
      await writeFile(notes, "# my notes\n", "utf8");
      await chmod(skillFile, 0o000);

      try {
        const { exitCode, result } = await runSync(root);

        expect(exitCode).toBe(0);
        expect(result.refused).toEqual([
          { skill: "prisma-8", dirs: [".claude/skills"] },
        ]);
        expect(result.synced.flatMap((skill) => skill.dirs)).not.toContain(
          ".claude/skills",
        );
        expect(await exists(notes)).toBe(true);
        expect(await exists(skillFile)).toBe(true);
      } finally {
        await chmod(skillFile, 0o644);
      }
      expect(await readFile(skillFile, "utf8")).toBe(
        "---\nname: prisma-8\n---\n\nMine.\n",
      );
    },
  );

  it.skipIf(process.platform === "win32")(
    "refuses a skill directory that cannot be inspected",
    async () => {
      const root = await makeProjectRoot();
      await installPackage(root, {
        name: "@prisma/orm-postgres",
        version: "8.1.0",
        skills: ["prisma-8"],
      });
      const userSkill = path.join(root, ".claude/skills", "prisma-8");
      await mkdir(userSkill, { recursive: true });
      const notes = path.join(userSkill, "notes.md");
      await writeFile(notes, "# my notes\n", "utf8");
      await chmod(userSkill, 0o000);

      try {
        const { exitCode, result } = await runSync(root);

        expect(exitCode).toBe(0);
        expect(result.refused).toEqual([
          { skill: "prisma-8", dirs: [".claude/skills"] },
        ]);
        expect(result.synced.flatMap((skill) => skill.dirs)).not.toContain(
          ".claude/skills",
        );
      } finally {
        await chmod(userSkill, 0o755);
      }
      expect(await readFile(notes, "utf8")).toBe("# my notes\n");
    },
  );

  it("removes an old CLI's .gitignore from a copy that is already current", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    await seedSyncedSkill(root, ".claude/skills", {
      skill: "prisma-8",
      library: "@prisma/orm-postgres",
      version: "8.1.0",
    });
    const gitignore = path.join(
      root,
      ".claude/skills",
      "prisma-8",
      ".gitignore",
    );
    await writeFile(gitignore, "*\n", "utf8");
    const skillBefore = await readFile(
      path.join(root, ".claude/skills", "prisma-8", "SKILL.md"),
      "utf8",
    );

    const { exitCode, result } = await runSync(root);

    expect(exitCode).toBe(0);
    expect(await exists(gitignore)).toBe(false);
    expect(
      await readFile(
        path.join(root, ".claude/skills", "prisma-8", "SKILL.md"),
        "utf8",
      ),
    ).toBe(skillBefore);
    // The current copy was cleaned, not resynced.
    expect(result.synced.flatMap((skill) => skill.dirs)).not.toContain(
      ".claude/skills",
    );
    expect(result.pruned).toEqual([]);
  });

  it("leaves a user's own .gitignore in a managed copy alone", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    await seedSyncedSkill(root, ".claude/skills", {
      skill: "prisma-8",
      library: "@prisma/orm-postgres",
      version: "8.1.0",
    });
    const gitignore = path.join(
      root,
      ".claude/skills",
      "prisma-8",
      ".gitignore",
    );
    await writeFile(gitignore, "# keep these copies out of git\n*\n", "utf8");

    const { exitCode } = await runSync(root);

    expect(exitCode).toBe(0);
    expect(await readFile(gitignore, "utf8")).toBe(
      "# keep these copies out of git\n*\n",
    );
  });

  it("repairs a partial tree that lost its SKILL.md", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    // What an interrupted copy leaves: files, but no SKILL.md yet.
    await mkdir(path.join(root, ".claude/skills", "prisma-8", "references"), {
      recursive: true,
    });
    await writeFile(
      path.join(root, ".claude/skills", "prisma-8", "references", "usage.md"),
      "# half-copied\n",
      "utf8",
    );

    const { exitCode, result } = await runSync(root);

    expect(exitCode).toBe(0);
    expect(result.refused).toEqual([]);
    expect(result.synced[0]?.dirs).toEqual([...HARNESS_SKILL_DIRS]);
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.1.0");
  });

  it("re-syncs after the copies are deleted by hand", async () => {
    const root = await makeProjectRoot();
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
    await runSync(root);
    await rm(path.join(root, ".claude/skills"), {
      recursive: true,
      force: true,
    });

    const { result } = await runSync(root);

    expect(result.synced[0]?.dirs).toEqual([".claude/skills"]);
  });
});

describe("skill directories reached through a symbolic link", () => {
  function configuredCli(agents: readonly AgentName[]) {
    return createTestCli({
      commandFamilies: [skillsCommandFamily],
      commands: SKILLS_COMMANDS,
      groups: { skills: { brief: "Keep Prisma agent skills current" } },
      config: { skills: { agents: [...agents] } },
      now: () => new Date(0),
    });
  }

  async function syncAs(
    root: string,
    agents: readonly AgentName[],
  ): Promise<{ exitCode: number; result: SkillsSyncResult }> {
    const run = await configuredCli(agents).run(["skills", "sync"], {
      cwd: root,
    });
    return {
      exitCode: run.exitCode,
      result: run.presented?.data as SkillsSyncResult,
    };
  }

  async function linkDir(root: string, from: string, to: string) {
    await mkdir(path.join(root, to), { recursive: true });
    await mkdir(path.dirname(path.join(root, from)), { recursive: true });
    await symlink(path.join(root, to), path.join(root, from), "junction");
  }

  async function installPostgres(root: string): Promise<void> {
    await installPackage(root, {
      name: "@prisma/orm-postgres",
      version: "8.1.0",
      skills: ["prisma-8"],
    });
  }

  it("keeps the copies on a later sync when the configured directory links to another agent's", async () => {
    const root = await makeProjectRoot();
    await installPostgres(root);
    await linkDir(root, ".claude/skills", ".agents/skills");

    await syncAs(root, ["claude"]);
    const { exitCode, result } = await syncAs(root, ["claude"]);

    expect(exitCode).toBe(0);
    expect(result.pruned).toEqual([]);
    expect(await stampOf(root, ".agents/skills", "prisma-8")).toBe("8.1.0");
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.1.0");
  });

  it("keeps the copies on a later sync when another agent's directory links to the configured one", async () => {
    const root = await makeProjectRoot();
    await installPostgres(root);
    await linkDir(root, ".claude/skills", ".agents/skills");

    await syncAs(root, ["agents"]);
    const { exitCode, result } = await syncAs(root, ["agents"]);

    expect(exitCode).toBe(0);
    expect(result.pruned).toEqual([]);
    expect(await stampOf(root, ".agents/skills", "prisma-8")).toBe("8.1.0");
  });

  it("keeps the copy a configured skill directory links to", async () => {
    const root = await makeProjectRoot();
    await installPostgres(root);
    await seedSyncedSkill(root, ".agents/skills", {
      skill: "prisma-8",
      library: "@prisma/orm-postgres",
      version: "8.1.0",
    });
    await linkDir(root, ".claude/skills/prisma-8", ".agents/skills/prisma-8");

    const { exitCode, result } = await syncAs(root, ["claude"]);

    expect(exitCode).toBe(0);
    expect(result.pruned).toEqual([]);
    expect(await stampOf(root, ".agents/skills", "prisma-8")).toBe("8.1.0");
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.1.0");
  });

  it("updates a stale copy through a skill link and keeps the link", async () => {
    const root = await makeProjectRoot();
    await installPostgres(root);
    await seedSyncedSkill(root, ".agents/skills", {
      skill: "prisma-8",
      library: "@prisma/orm-postgres",
      version: "8.0.0",
    });
    await linkDir(root, ".claude/skills/prisma-8", ".agents/skills/prisma-8");

    const first = await syncAs(root, ["claude"]);
    const second = await syncAs(root, ["claude"]);

    expect(first.result.synced[0]?.dirs).toEqual([".claude/skills"]);
    expect(second.result.pruned).toEqual([]);
    expect(
      (
        await lstat(path.join(root, ".claude/skills/prisma-8"))
      ).isSymbolicLink(),
    ).toBe(true);
    expect(await stampOf(root, ".agents/skills", "prisma-8")).toBe("8.1.0");
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.1.0");
  });

  it("refuses a skill link into the package's own files, and list agrees", async () => {
    const root = await makeProjectRoot();
    await installPostgres(root);
    const sourceSkill = "node_modules/@prisma/orm-postgres/skills/prisma-8";
    await linkDir(root, ".claude/skills/prisma-8", sourceSkill);

    const run = await configuredCli(["claude"]).run(["skills", "sync"], {
      cwd: root,
      isTty: { stdout: true, stderr: true },
    });
    const result = run.presented?.data as SkillsSyncResult;
    const list = await configuredCli(["claude"]).run(["skills", "list"], {
      cwd: root,
    });
    const listed = list.presented?.data as SkillsListResult;

    expect(run.exitCode).toBe(0);
    expect(result.synced).toEqual([]);
    expect(result.refused).toEqual([
      { skill: "prisma-8", dirs: [".claude/skills"] },
    ]);
    expect(run.stderr).toContain("1 directory is not managed by this CLI");
    expect(listed.upToDate).toBe(true);
    expect(listed.skills[0]?.targets[0]?.state).toBe("unmanaged");
    expect(
      await stampOf(
        root,
        "node_modules/@prisma/orm-postgres/skills",
        "prisma-8",
      ),
    ).toBe("8.1.0");
  });

  it("refuses a skill link into another installed package's files", async () => {
    const root = await makeProjectRoot();
    await installPostgres(root);
    await installPackage(root, {
      name: "@prisma/orm-sqlite",
      version: "8.0.0",
      skills: ["prisma-8"],
    });
    const otherSkill = "node_modules/@prisma/orm-sqlite/skills";
    await linkDir(root, ".claude/skills/prisma-8", `${otherSkill}/prisma-8`);

    const { exitCode, result } = await syncAs(root, ["claude"]);

    expect(exitCode).toBe(0);
    expect(result.synced).toEqual([]);
    expect(result.refused).toEqual([
      { skill: "prisma-8", dirs: [".claude/skills"] },
    ]);
    expect(await stampOf(root, otherSkill, "prisma-8")).toBe("8.0.0");
  });

  it("refuses a harness directory linked to another installed package's skills", async () => {
    const root = await makeProjectRoot();
    await installPostgres(root);
    await installPackage(root, {
      name: "@prisma/orm-sqlite",
      version: "8.0.0",
      skills: ["prisma-8"],
    });
    const otherSkills = "node_modules/@prisma/orm-sqlite/skills";
    await mkdir(path.join(root, ".claude"), { recursive: true });
    await symlink(
      path.join(root, otherSkills),
      path.join(root, ".claude/skills"),
      "junction",
    );

    const { exitCode, result } = await syncAs(root, ["claude"]);

    expect(exitCode).toBe(0);
    expect(result.synced).toEqual([]);
    expect(result.refused).toEqual([
      { skill: "prisma-8", dirs: [".claude/skills"] },
    ]);
    expect(await stampOf(root, otherSkills, "prisma-8")).toBe("8.0.0");
  });

  it("never prunes inside the package an unconfigured harness directory links to", async () => {
    const root = await makeProjectRoot();
    await installPostgres(root);
    const sourceSkills = "node_modules/@prisma/orm-postgres/skills";
    await mkdir(path.join(root, ".claude"), { recursive: true });
    await symlink(
      path.join(root, sourceSkills),
      path.join(root, ".claude/skills"),
      "junction",
    );

    const { exitCode, result } = await syncAs(root, ["agents"]);

    expect(exitCode).toBe(0);
    expect(result.pruned).toEqual([]);
    expect(await stampOf(root, sourceSkills, "prisma-8")).toBe("8.1.0");
    expect(await stampOf(root, ".agents/skills", "prisma-8")).toBe("8.1.0");
  });

  it("writes through a skill link in a project that sits under a node_modules directory", async () => {
    const base = await makeProjectRoot();
    const root = path.join(base, "node_modules", "project");
    await mkdir(root, { recursive: true });
    await writeFile(
      path.join(root, "package.json"),
      `${JSON.stringify({ name: "project", version: "0.0.0" })}\n`,
      "utf8",
    );
    await installPostgres(root);
    await seedSyncedSkill(root, ".agents/skills", {
      skill: "prisma-8",
      library: "@prisma/orm-postgres",
      version: "8.0.0",
    });
    await linkDir(root, ".claude/skills/prisma-8", ".agents/skills/prisma-8");

    const { exitCode, result } = await syncAs(root, ["claude"]);

    expect(exitCode).toBe(0);
    expect(result.refused).toEqual([]);
    expect(
      (
        await lstat(path.join(root, ".claude/skills/prisma-8"))
      ).isSymbolicLink(),
    ).toBe(true);
    expect(await stampOf(root, ".agents/skills", "prisma-8")).toBe("8.1.0");
  });

  async function writePostgresPackage(
    dir: string,
    version = "8.1.0",
  ): Promise<void> {
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "package.json"),
      `${JSON.stringify({
        name: "@prisma/orm-postgres",
        version,
        exports: { ".": "./index.js", "./package.json": "./package.json" },
      })}\n`,
      "utf8",
    );
    await writeFile(path.join(dir, "index.js"), "module.exports = {};\n");
    await writeSkillTree(path.join(dir, "skills", "prisma-8"), {
      skill: "prisma-8",
      library: "@prisma/orm-postgres",
      version,
    });
  }

  async function makeExampleApp(): Promise<{ app: string; pkg: string }> {
    const pkg = path.join(await makeProjectRoot(), "orm-postgres");
    await writePostgresPackage(pkg);
    const app = path.join(pkg, "examples", "app");
    await mkdir(path.join(app, "node_modules", "@prisma"), { recursive: true });
    await writeFile(
      path.join(app, "package.json"),
      `${JSON.stringify({ name: "app", version: "0.0.0" })}\n`,
      "utf8",
    );
    await symlink(
      pkg,
      path.join(app, "node_modules", "@prisma", "orm-postgres"),
      "junction",
    );
    return { app, pkg };
  }

  it("syncs and prunes normally in a project that is itself a source package", async () => {
    const root = await makeProjectRoot();
    await writePostgresPackage(root);
    await seedSyncedSkill(root, ".agents/skills", {
      skill: "prisma-8",
      library: "@prisma/orm-postgres",
      version: "8.1.0",
    });

    const { exitCode, result } = await syncAs(root, ["claude"]);

    expect(exitCode).toBe(0);
    expect(result.refused).toEqual([]);
    expect(result.synced[0]?.dirs).toEqual([".claude/skills"]);
    expect(result.pruned).toEqual([
      {
        skill: "prisma-8",
        library: "@prisma/orm-postgres",
        dirs: [".agents/skills"],
      },
    ]);
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.1.0");
    expect(await stampOf(root, "skills", "prisma-8")).toBe("8.1.0");
  });

  it("keeps the copies on a later sync through a harness link in a project that is itself a source package", async () => {
    const root = await makeProjectRoot();
    await writePostgresPackage(root);
    await linkDir(root, ".claude/skills", ".agents/skills");

    const first = await syncAs(root, ["claude"]);
    const second = await syncAs(root, ["claude"]);

    expect(first.result.synced[0]?.dirs).toEqual([".claude/skills"]);
    expect(second.exitCode).toBe(0);
    expect(second.result.refused).toEqual([]);
    expect(second.result.pruned).toEqual([]);
    expect(await stampOf(root, ".agents/skills", "prisma-8")).toBe("8.1.0");
  });

  it("writes through a skill link in a project that is itself a source package", async () => {
    const root = await makeProjectRoot();
    await writePostgresPackage(root);
    await seedSyncedSkill(root, ".agents/skills", {
      skill: "prisma-8",
      library: "@prisma/orm-postgres",
      version: "8.0.0",
    });
    await linkDir(root, ".claude/skills/prisma-8", ".agents/skills/prisma-8");

    const { exitCode, result } = await syncAs(root, ["claude"]);

    expect(exitCode).toBe(0);
    expect(result.refused).toEqual([]);
    expect(result.synced[0]?.dirs).toEqual([".claude/skills"]);
    expect(
      (
        await lstat(path.join(root, ".claude/skills/prisma-8"))
      ).isSymbolicLink(),
    ).toBe(true);
    expect(await stampOf(root, ".agents/skills", "prisma-8")).toBe("8.1.0");
  });

  it("syncs normally in an example app inside the source package", async () => {
    const { app } = await makeExampleApp();

    const { exitCode, result } = await syncAs(app, ["claude"]);

    expect(exitCode).toBe(0);
    expect(result.refused).toEqual([]);
    expect(result.synced[0]?.dirs).toEqual([".claude/skills"]);
    expect(await stampOf(app, ".claude/skills", "prisma-8")).toBe("8.1.0");
  });

  it("refuses an example app's harness link to its package's own skills", async () => {
    const { app, pkg } = await makeExampleApp();
    await mkdir(path.join(app, ".claude"), { recursive: true });
    await symlink(
      path.join(pkg, "skills"),
      path.join(app, ".claude/skills"),
      "junction",
    );

    const { exitCode, result } = await syncAs(app, ["claude"]);

    expect(exitCode).toBe(0);
    expect(result.synced).toEqual([]);
    expect(result.refused).toEqual([
      { skill: "prisma-8", dirs: [".claude/skills"] },
    ]);
    expect(await stampOf(pkg, "skills", "prisma-8")).toBe("8.1.0");
  });

  it("keeps a managed copy that a harness directory links to and writes inside it", async () => {
    const root = await makeProjectRoot();
    await installPostgres(root);
    await linkDir(root, ".claude/skills", ".agents/skills/prisma-7");
    await seedSyncedSkill(root, ".agents/skills", {
      skill: "prisma-7",
      library: "@prisma/orm-postgres",
      version: "7.0.0",
    });

    const { exitCode, result } = await syncAs(root, ["claude"]);

    expect(exitCode).toBe(0);
    expect(result.pruned).toEqual([]);
    expect(result.synced[0]?.dirs).toEqual([".claude/skills"]);
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.1.0");
    expect(await stampOf(root, ".agents/skills", "prisma-7")).toBe("7.0.0");
  });

  it("refuses a skill link into an older copy a workspace member resolves outside the project", async () => {
    const root = await makeProjectRoot();
    await installPostgres(root);
    const checkout = path.join(await makeProjectRoot(), "orm-postgres");
    await writePostgresPackage(checkout, "8.0.0");
    await writeWorkspaceConfig(root, ["apps/*"]);
    await writeMember(root, "apps/web");
    await mkdir(path.join(root, "apps/web/node_modules/@prisma"), {
      recursive: true,
    });
    await symlink(
      checkout,
      path.join(root, "apps/web/node_modules/@prisma/orm-postgres"),
      "junction",
    );
    await mkdir(path.join(root, ".claude/skills"), { recursive: true });
    await symlink(
      path.join(checkout, "skills", "prisma-8"),
      path.join(root, ".claude/skills/prisma-8"),
      "junction",
    );

    const { exitCode, result } = await syncAs(root, ["claude"]);

    expect(exitCode).toBe(0);
    expect(result.synced).toEqual([]);
    expect(result.refused).toEqual([
      { skill: "prisma-8", dirs: [".claude/skills"] },
    ]);
    expect(await stampOf(checkout, "skills", "prisma-8")).toBe("8.0.0");
  });

  it("replaces a dangling skill link with a copy", async () => {
    const root = await makeProjectRoot();
    await installPostgres(root);
    await linkDir(root, ".claude/skills/prisma-8", "shared/prisma-8");
    await rm(path.join(root, "shared/prisma-8"), { recursive: true });

    const { exitCode, result } = await syncAs(root, ["claude"]);

    expect(exitCode).toBe(0);
    expect(result.synced[0]?.dirs).toEqual([".claude/skills"]);
    expect(
      (
        await lstat(path.join(root, ".claude/skills/prisma-8"))
      ).isSymbolicLink(),
    ).toBe(false);
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.1.0");
    expect(await exists(path.join(root, "shared/prisma-8"))).toBe(false);
  });

  it("replaces a skill link to a directory without a SKILL.md and leaves that directory alone", async () => {
    const root = await makeProjectRoot();
    await installPostgres(root);
    await linkDir(root, ".claude/skills/prisma-8", "docs/prisma-8");
    await writeFile(path.join(root, "docs/prisma-8/notes.md"), "# mine\n");

    const { exitCode, result } = await syncAs(root, ["claude"]);

    expect(exitCode).toBe(0);
    expect(result.synced[0]?.dirs).toEqual([".claude/skills"]);
    expect(
      (
        await lstat(path.join(root, ".claude/skills/prisma-8"))
      ).isSymbolicLink(),
    ).toBe(false);
    expect(await stampOf(root, ".claude/skills", "prisma-8")).toBe("8.1.0");
    expect(
      await readFile(path.join(root, "docs/prisma-8/notes.md"), "utf8"),
    ).toBe("# mine\n");
    expect(await exists(path.join(root, "docs/prisma-8/SKILL.md"))).toBe(false);
  });

  it("reports both paths when two harness paths are one directory", async () => {
    const root = await makeProjectRoot();
    await installPostgres(root);
    await linkDir(root, ".claude/skills", ".agents/skills");

    const { exitCode, result } = await syncAs(root, ["claude", "agents"]);

    expect(exitCode).toBe(0);
    expect(result.synced[0]?.dirs).toEqual([
      ".claude/skills",
      ".agents/skills",
    ]);
    expect(await stampOf(root, ".agents/skills", "prisma-8")).toBe("8.1.0");
  });

  it("keeps the directory a parent link points at when it removes the last copy", async () => {
    const root = await makeProjectRoot();
    await linkDir(root, ".claude", ".agents");
    await seedSyncedSkill(root, ".agents/skills", {
      skill: "prisma-7",
      library: "@prisma/orm-postgres",
      version: "8.0.0",
    });

    const first = await syncAs(root, ["agents"]);
    expect(first.exitCode).toBe(0);
    expect(await exists(path.join(root, ".agents/skills", "prisma-7"))).toBe(
      false,
    );
    expect(await exists(path.join(root, ".claude"))).toBe(true);

    await installPostgres(root);
    const second = await syncAs(root, ["agents"]);

    expect(second.exitCode).toBe(0);
    expect(await stampOf(root, ".agents/skills", "prisma-8")).toBe("8.1.0");
  });

  it("does not list the copies a configured directory links to as orphaned", async () => {
    const root = await makeProjectRoot();
    await installPostgres(root);
    await linkDir(root, ".claude/skills", ".agents/skills");
    await syncAs(root, ["claude"]);

    const run = await configuredCli(["claude"]).run(["skills", "list"], {
      cwd: root,
    });
    const result = run.presented?.data as SkillsListResult;

    expect(result.orphaned).toEqual([]);
    expect(result.upToDate).toBe(true);
  });

  it("keeps the directory a link points at when it removes the last copy", async () => {
    const root = await makeProjectRoot();
    await linkDir(root, ".claude/skills", ".agents/skills");
    await seedSyncedSkill(root, ".agents/skills", {
      skill: "prisma-7",
      library: "@prisma/orm-postgres",
      version: "8.0.0",
    });

    const first = await syncAs(root, ["claude"]);
    expect(first.exitCode).toBe(0);
    expect(await exists(path.join(root, ".agents/skills", "prisma-7"))).toBe(
      false,
    );
    expect(await exists(path.join(root, ".claude/skills"))).toBe(true);

    await installPostgres(root);
    const second = await syncAs(root, ["claude"]);

    expect(second.exitCode).toBe(0);
    expect(await stampOf(root, ".agents/skills", "prisma-8")).toBe("8.1.0");
  });
});
