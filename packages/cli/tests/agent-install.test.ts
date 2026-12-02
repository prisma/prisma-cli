import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createTestCli } from "@prisma/cli-engine/testing";
import { parse as parseToml } from "smol-toml";
import { afterEach, describe, expect, it } from "vitest";
import { agentCommandFamily } from "../src/cli";
import { skillsCommandFamily } from "../src/commands/skills/family";
import { maybeWriteSkillsStaleNotice } from "../src/skills-check";
import { isolateModuleResolution } from "./helpers/skills-fixture";
import { mountsFor } from "./service-testkit";

const LIBRARY_VERSION_RE = /library_version:\s*"([^"]+)"/;
const roots: string[] = [];

isolateModuleResolution();

async function makeTempDir(prefix = "prisma-agent-install-unit-") {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  roots.push(dir);
  return dir;
}

function makeCli() {
  return createTestCli({
    commandFamilies: [agentCommandFamily, skillsCommandFamily],
    commands: mountsFor(["agent", "skills"]),
    groups: {
      agent: { brief: "Connect an AI agent to Prisma" },
      skills: { brief: "Manage Prisma skills" },
    },
    now: () => new Date(0),
  });
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("prisma agent install", () => {
  it("installs all clients using shared skill directories and deduplicates .agents/skills", async () => {
    const cwd = await makeTempDir();
    const run = await makeCli().run(["agent", "install"], { cwd });
    expect(run.exitCode).toBe(0);

    const data = run.presented?.data as {
      projectRoot: string;
      url: string;
      clients: string[];
      changedFiles: string[];
    };
    expect(data.projectRoot).toBe(path.resolve(cwd));
    expect(data.url).toBe("https://mcp.prisma.io/mcp");
    expect(data.clients).toEqual(["codex", "claude", "pi", "cursor"]);
    expect(data.changedFiles).toEqual([
      ".codex/config.toml",
      ".mcp.json",
      ".pi/mcp.json",
      ".cursor/mcp.json",
      ".agents/skills/prisma-agent-enrollment/SKILL.md",
      ".claude/skills/prisma-agent-enrollment/SKILL.md",
      ".cursor/skills/prisma-agent-enrollment/SKILL.md",
    ]);

    expect(
      parseToml(await readFile(path.join(cwd, ".codex/config.toml"), "utf8")),
    ).toEqual({
      mcp_servers: { prisma: { url: "https://mcp.prisma.io/mcp" } },
    });
    expect(
      JSON.parse(await readFile(path.join(cwd, ".mcp.json"), "utf8")),
    ).toEqual({
      mcpServers: {
        prisma: { type: "http", url: "https://mcp.prisma.io/mcp" },
      },
    });
    expect(
      JSON.parse(await readFile(path.join(cwd, ".pi/mcp.json"), "utf8")),
    ).toEqual({
      mcpServers: {
        prisma: { url: "https://mcp.prisma.io/mcp" },
      },
    });
    expect(
      JSON.parse(await readFile(path.join(cwd, ".cursor/mcp.json"), "utf8")),
    ).toEqual({
      mcpServers: {
        prisma: { url: "https://mcp.prisma.io/mcp" },
      },
    });

    // Rerun is idempotent and writes nothing.
    const rerun = await makeCli().run(["agent", "install"], { cwd });
    expect(rerun.exitCode).toBe(0);
    expect(
      (rerun.presented?.data as { changedFiles: string[] }).changedFiles,
    ).toEqual([]);
  });

  it("maps Pi to .agents/skills and upgrades stale Prisma-managed skills", async () => {
    const cwd = await makeTempDir();
    await mkdir(path.join(cwd, ".agents/skills/prisma-agent-enrollment"), {
      recursive: true,
    });
    await writeFile(
      path.join(cwd, ".agents/skills/prisma-agent-enrollment/SKILL.md"),
      `---\nname: prisma-agent-enrollment\nmetadata:\n  library: "prisma"\n  library_version: "0.0.1"\n---\nOld\n`,
    );

    const run = await makeCli().run(["agent", "install", "--client", "pi"], {
      cwd,
    });
    expect(run.exitCode).toBe(0);
    const data = run.presented?.data as { changedFiles: string[] };
    expect(data.changedFiles).toEqual([
      ".pi/mcp.json",
      ".agents/skills/prisma-agent-enrollment/SKILL.md",
    ]);
    const updated = await readFile(
      path.join(cwd, ".agents/skills/prisma-agent-enrollment/SKILL.md"),
      "utf8",
    );
    expect(updated).toContain("get_agent_connection");
  });

  it("anchors MCP configs and skills at the workspace root when run inside a workspace member", async () => {
    const root = await makeTempDir();
    await mkdir(path.join(root, ".git"));
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
      }),
    );
    const member = path.join(root, "packages/app");
    await mkdir(member, { recursive: true });
    await writeFile(
      path.join(member, "package.json"),
      JSON.stringify({ name: "app", private: true }),
    );

    const run = await makeCli().run(
      ["agent", "install", "--client", "claude"],
      { cwd: member },
    );
    expect(run.exitCode).toBe(0);
    const data = run.presented?.data as { projectRoot: string };
    expect(data.projectRoot).toBe(path.resolve(root));
    expect(
      JSON.parse(await readFile(path.join(root, ".mcp.json"), "utf8")),
    ).toEqual({
      mcpServers: {
        prisma: { type: "http", url: "https://mcp.prisma.io/mcp" },
      },
    });
    expect(
      await readFile(
        path.join(root, ".claude/skills/prisma-agent-enrollment/SKILL.md"),
        "utf8",
      ),
    ).toContain("get_agent_connection");
    await expect(
      readFile(path.join(member, ".mcp.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("allows loopback HTTP URLs for local dev and rejects non-loopback HTTP, query strings, credentials, and fragments", async () => {
    const cwd = await makeTempDir();
    await Promise.all(
      [
        "http://localhost:8791/mcp",
        "http://127.0.0.1:8791/mcp",
        "http://[::1]:8791/mcp",
      ].map(async (validUrl) => {
        const dir = await makeTempDir();
        const run = await makeCli().run(
          ["agent", "install", "--client", "codex", "--url", validUrl],
          { cwd: dir },
        );
        expect(run.exitCode).toBe(0);
      }),
    );

    await Promise.all(
      [
        "http://mcp.prisma.io/mcp",
        "https://mcp.prisma.io/mcp?foo=bar",
        "https://user:pass@mcp.prisma.io/mcp",
        "https://mcp.prisma.io/mcp#section",
        "not-a-url",
      ].map(async (badUrl) => {
        const run = await makeCli().run(
          ["agent", "install", "--client", "codex", "--url", badUrl],
          { cwd },
        );
        expect(run.exitCode).toBe(2);
      }),
    );
  });

  it("refuses unmanaged skills and symlinks escaping or looping inside the project root before writing any file", async () => {
    const cwd = await makeTempDir();
    const outside = await makeTempDir();
    await mkdir(path.join(cwd, ".claude"), { recursive: true });
    await symlink(outside, path.join(cwd, ".claude/skills"), "dir");

    const run = await makeCli().run(
      ["agent", "install", "--client", "claude"],
      { cwd },
    );
    expect(run.exitCode).toBe(2);
    await expect(readFile(path.join(cwd, ".mcp.json"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(
      readFile(path.join(outside, "prisma-agent-enrollment/SKILL.md")),
    ).rejects.toMatchObject({ code: "ENOENT" });

    // An internal symlink pointing back to the project root (even with a stale
    // Prisma-stamped SKILL.md) must be rejected so replaceTree never deletes
    // unrelated project files.
    const internal = await makeTempDir();
    await writeFile(path.join(internal, "keep.txt"), "do not delete");
    await writeFile(
      path.join(internal, "SKILL.md"),
      '---\nname: prisma-agent-enrollment\nmetadata:\n  library: prisma\n  library_version: "0.0.1"\n---\n',
    );
    await mkdir(path.join(internal, ".agents/skills"), { recursive: true });
    await symlink(
      internal,
      path.join(internal, ".agents/skills/prisma-agent-enrollment"),
      "dir",
    );

    const internalRun = await makeCli().run(
      ["agent", "install", "--client", "codex"],
      { cwd: internal },
    );
    expect(internalRun.exitCode).toBe(2);
    expect(await readFile(path.join(internal, "keep.txt"), "utf8")).toBe(
      "do not delete",
    );
    await expect(
      readFile(path.join(internal, ".codex/config.toml")),
    ).rejects.toMatchObject({ code: "ENOENT" });

    // A non-empty skill directory without SKILL.md must be refused so user files
    // are never removed by replaceTree.
    const unstamped = await makeTempDir();
    await mkdir(
      path.join(unstamped, ".agents/skills/prisma-agent-enrollment"),
      { recursive: true },
    );
    await writeFile(
      path.join(unstamped, ".agents/skills/prisma-agent-enrollment/notes.txt"),
      "user notes",
    );

    const unstampedRun = await makeCli().run(
      ["agent", "install", "--client", "codex"],
      { cwd: unstamped },
    );
    expect(unstampedRun.exitCode).toBe(2);
    expect(
      await readFile(
        path.join(
          unstamped,
          ".agents/skills/prisma-agent-enrollment/notes.txt",
        ),
        "utf8",
      ),
    ).toBe("user notes");
    await expect(
      readFile(path.join(unstamped, ".codex/config.toml")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("stays in sync with prisma skills sync when prisma is installed in the project", async () => {
    const cwd = await makeTempDir();
    const skillSource = path.resolve(
      import.meta.dirname,
      "../../../skills/prisma-agent-enrollment/SKILL.md",
    );
    const skillContent = await readFile(skillSource, "utf8");
    const versionMatch = LIBRARY_VERSION_RE.exec(skillContent);
    const version = versionMatch?.[1] ?? "8.0.0-rc.37";

    const prismaPkg = path.join(cwd, "node_modules/prisma");
    await mkdir(path.join(prismaPkg, "skills/prisma-agent-enrollment"), {
      recursive: true,
    });
    await writeFile(
      path.join(prismaPkg, "package.json"),
      JSON.stringify({ name: "prisma", version }),
    );
    await writeFile(
      path.join(prismaPkg, "skills/prisma-agent-enrollment/SKILL.md"),
      skillContent,
    );

    const installRun = await makeCli().run(["agent", "install"], { cwd });
    expect(installRun.exitCode).toBe(0);

    const syncRun = await makeCli().run(["skills", "sync"], { cwd });
    expect(syncRun.exitCode).toBe(0);
    const syncData = syncRun.presented?.data as {
      synced: Array<{ skill: string; dirs: string[] }>;
      pruned: unknown[];
      refused: unknown[];
    };
    expect(syncData.pruned).toEqual([]);
    expect(syncData.refused).toEqual([]);
    // .agents, .claude, and .cursor were already synced by agent install; only .devin needed syncing.
    expect(syncData.synced).toEqual([
      {
        skill: "prisma-agent-enrollment",
        library: "prisma",
        version,
        dirs: [".devin/skills"],
      },
    ]);
  });

  it("suppresses the post-command skills staleness check for the agent group", async () => {
    const cwd = await makeTempDir();
    let stderr = "";
    await maybeWriteSkillsStaleNotice({
      env: {},
      argv: ["agent", "install"],
      cwd,
      stdout: { write: () => {} },
      stderr: {
        write: (chunk) => {
          stderr += chunk;
        },
      },
      loadConfig: async () => {
        throw new Error("should not load config when suppressed");
      },
    });
    expect(stderr).toBe("");
  });
});
