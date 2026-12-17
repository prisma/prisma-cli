/**
 * The post-login tip resolves after the credential is stored, so a
 * status scan that throws must yield no tip rather than a failed login.
 */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { Result } from "better-result";
import { describe, expect, it, vi } from "vitest";

import { resolveAgentSetupTipCommand } from "../src/commands/auth/agent-setup-tip";
import { loadSkillsConfig } from "../src/commands/skills/config";
import { resolvePrismaCliPackageCommand } from "../src/lib/agent/cli-command";
import { readSkillsStatus } from "../src/lib/skills/status";
import {
  makeProjectRoot,
  writeConfigFile,
  writeMember,
  writeWorkspaceConfig,
} from "./helpers/skills-fixture";

vi.mock("../src/lib/skills/status", () => ({
  readSkillsStatus: vi.fn(),
}));
vi.mock("../src/lib/agent/cli-command", () => ({
  resolvePrismaCliPackageCommand: vi.fn(),
}));
vi.mock("../src/commands/skills/config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../src/commands/skills/config")>();
  return {
    ...actual,
    loadSkillsConfig: vi.fn(actual.loadSkillsConfig),
  };
});

const mockedRead = vi.mocked(readSkillsStatus);
const mockedResolve = vi.mocked(resolvePrismaCliPackageCommand);
const mockedConfig = vi.mocked(loadSkillsConfig);

function tipContext(cwd: string, configPath?: string) {
  return { cwd, configPath, env: {}, signal: new AbortController().signal };
}

describe("resolveAgentSetupTipCommand", () => {
  it("returns null when the status scan throws", async () => {
    mockedRead.mockRejectedValueOnce(new Error("unreadable project"));

    await expect(
      resolveAgentSetupTipCommand(tipContext("/nowhere")),
    ).resolves.toBeNull();
  });

  it("returns null when the command resolver throws", async () => {
    mockedRead.mockResolvedValueOnce({
      projectRoot: "/project",
      checkDisabled: false,
      packages: [
        {
          name: "@prisma/orm-postgres",
          version: "8.1.0",
          dir: "/project/node_modules/@prisma/orm-postgres",
          dirs: ["/project/node_modules/@prisma/orm-postgres"],
          conflictingVersions: [],
        },
      ],
      skills: [],
      orphans: [],
      upToDate: false,
    });
    mockedResolve.mockRejectedValueOnce(
      Object.assign(new Error("EACCES: permission denied"), {
        code: "EACCES",
      }),
    );

    await expect(
      resolveAgentSetupTipCommand(tipContext("/project")),
    ).resolves.toBeNull();
    expect(mockedResolve).toHaveBeenCalled();
  });

  it.each([
    [{ CI: "true" }, false],
    [{ GITHUB_ACTIONS: "true" }, false],
    [{ CI: "false" }, true],
  ])("in env %o reads the project: %s", async (env, reads) => {
    mockedRead.mockClear();
    mockedRead.mockResolvedValueOnce({
      projectRoot: "/project",
      checkDisabled: false,
      packages: [],
      skills: [],
      orphans: [],
      upToDate: true,
    });

    await expect(
      resolveAgentSetupTipCommand({ ...tipContext("/project"), env }),
    ).resolves.toBeNull();
    expect(mockedRead.mock.calls.length > 0).toBe(reads);
  });

  it("skips the orphan scan it never reads", async () => {
    mockedRead.mockResolvedValueOnce({
      projectRoot: "/project",
      checkDisabled: false,
      packages: [],
      skills: [],
      orphans: [],
      upToDate: true,
    });

    await expect(
      resolveAgentSetupTipCommand(tipContext("/project")),
    ).resolves.toBeNull();
    expect(mockedRead).toHaveBeenCalledWith(
      path.resolve("/project"),
      expect.objectContaining({ orphans: false }),
    );
  });

  it("reads the project config through the file --config named", async () => {
    mockedConfig.mockResolvedValueOnce(
      Result.ok({
        config: { check: false, agents: [], agentsConfigured: false },
        files: [],
      }),
    );
    const statusScansBefore = mockedRead.mock.calls.length;

    await expect(
      resolveAgentSetupTipCommand(
        tipContext("/project", "custom/prisma.config.ts"),
      ),
    ).resolves.toBeNull();
    expect(mockedConfig).toHaveBeenCalledWith(
      expect.any(Function),
      "custom/prisma.config.ts",
    );
    expect(mockedRead.mock.calls.length).toBe(statusScansBefore);
  });

  it("reads the workspace root's copies and config from a workspace member", async () => {
    const root = await makeProjectRoot("tip-");
    await mkdir(path.join(root, ".git"), { recursive: true });
    await writeWorkspaceConfig(root, ["packages/*"]);
    await writeMember(root, "packages/api");
    const member = path.join(root, "packages", "api");
    await writeConfigFile(root, { skills: { agents: ["claude"] } });
    await writeConfigFile(member, {
      parent: false,
      skills: { agents: ["cursor"] },
    });
    mockedRead.mockResolvedValueOnce({
      projectRoot: root,
      checkDisabled: false,
      packages: [],
      skills: [],
      orphans: [],
      upToDate: true,
    });

    await expect(
      resolveAgentSetupTipCommand(tipContext(member)),
    ).resolves.toBeNull();
    expect(mockedRead).toHaveBeenLastCalledWith(root, {
      orphans: false,
      agents: ["claude"],
      members: [member],
    });
  });
});
