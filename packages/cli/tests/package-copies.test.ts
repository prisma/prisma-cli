/**
 * Finding a second copy of a Prisma package: the project's copy, found
 * by walking up to the repository boundary, against the copy the shell
 * resolves from its own file. Every layout is real directories in a
 * temporary folder, shaped the way npm, pnpm and global installs lay
 * them out.
 */
import { mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  COMPOSER_COMMAND_PACKAGES,
  findMismatchedPackageCopies,
  ORM_COMMAND_PACKAGES,
  projectPackageDirs,
} from "../src/lib/package-copies";

const TOOLCHAIN = "@prisma/orm-toolchain";
const FRAMEWORK = "@prisma/orm-framework";

async function makeRoot(): Promise<string> {
  return await realpath(
    await mkdtemp(path.join(os.tmpdir(), "prisma-package-copies-")),
  );
}

/** A package directory with the manifest shape our packages publish. */
async function writePackage(
  packageDir: string,
  name: string,
  version: string,
): Promise<string> {
  await mkdir(packageDir, { recursive: true });
  await writeFile(
    path.join(packageDir, "package.json"),
    `${JSON.stringify({
      name,
      version,
      type: "module",
      exports: { "./package.json": "./package.json" },
    })}\n`,
    "utf8",
  );
  return packageDir;
}

/** A `prisma` install: its package directory, and the bundled entry
 *  the shell resolves from. */
async function writePrisma(
  prismaDir: string,
  version: string,
): Promise<string> {
  await writePackage(prismaDir, "prisma", version);
  const bin = path.join(prismaDir, "dist", "prisma.js");
  await mkdir(path.dirname(bin), { recursive: true });
  await writeFile(bin, "", "utf8");
  return bin;
}

async function makeRepository(dir: string): Promise<string> {
  await mkdir(path.join(dir, ".git"), { recursive: true });
  return dir;
}

describe("finding a second copy of an ORM package", () => {
  it("finds none in an npm project whose prisma shares the hoisted copy", async () => {
    const app = await makeRepository(path.join(await makeRoot(), "app"));
    const shell = await writePrisma(
      path.join(app, "node_modules", "prisma"),
      "8.0.0-rc.25",
    );
    await writePackage(
      path.join(app, "node_modules", TOOLCHAIN),
      TOOLCHAIN,
      "8.0.0-rc.25",
    );
    await writePackage(
      path.join(app, "node_modules", FRAMEWORK),
      FRAMEWORK,
      "8.0.0-rc.25",
    );

    expect(
      await findMismatchedPackageCopies({
        projectDirs: [path.join(app, "src")],
        shellModuleFile: shell,
        packages: ORM_COMMAND_PACKAGES,
      }),
    ).toEqual([]);
  });

  it("finds the project's copy when prisma nests another version of its own", async () => {
    const app = await makeRepository(path.join(await makeRoot(), "app"));
    const prismaDir = path.join(app, "node_modules", "prisma");
    const shell = await writePrisma(prismaDir, "8.0.0-rc.25");
    const projectCopy = await writePackage(
      path.join(app, "node_modules", TOOLCHAIN),
      TOOLCHAIN,
      "8.0.0-rc.24",
    );
    const nestedCopy = await writePackage(
      path.join(prismaDir, "node_modules", TOOLCHAIN),
      TOOLCHAIN,
      "8.0.0-rc.25",
    );

    expect(
      await findMismatchedPackageCopies({
        projectDirs: [app],
        shellModuleFile: shell,
        packages: ORM_COMMAND_PACKAGES,
      }),
    ).toEqual([
      {
        name: TOOLCHAIN,
        project: { version: "8.0.0-rc.24", path: projectCopy },
        cli: { version: "8.0.0-rc.25", path: nestedCopy },
      },
    ]);
  });

  it("finds the same version installed twice, by a global prisma", async () => {
    const root = await makeRoot();
    const app = await makeRepository(path.join(root, "app"));
    const globalPrisma = path.join(
      root,
      "global",
      "lib",
      "node_modules",
      "prisma",
    );
    const shell = await writePrisma(globalPrisma, "8.0.0-rc.25");
    const globalCopy = await writePackage(
      path.join(globalPrisma, "node_modules", FRAMEWORK),
      FRAMEWORK,
      "8.0.0-rc.25",
    );
    const projectCopy = await writePackage(
      path.join(app, "node_modules", FRAMEWORK),
      FRAMEWORK,
      "8.0.0-rc.25",
    );

    expect(
      await findMismatchedPackageCopies({
        projectDirs: [app],
        shellModuleFile: shell,
        packages: ORM_COMMAND_PACKAGES,
      }),
    ).toEqual([
      {
        name: FRAMEWORK,
        project: { version: "8.0.0-rc.25", path: projectCopy },
        cli: { version: "8.0.0-rc.25", path: globalCopy },
      },
    ]);
  });

  it("finds none in a pnpm project, where both sides link into one store directory", async () => {
    const app = await makeRepository(path.join(await makeRoot(), "app"));
    const store = path.join(app, "node_modules", ".pnpm");
    const storedToolchain = await writePackage(
      path.join(
        store,
        "@prisma+orm-toolchain@8.0.0-rc.25",
        "node_modules",
        TOOLCHAIN,
      ),
      TOOLCHAIN,
      "8.0.0-rc.25",
    );
    const storedPrisma = path.join(
      store,
      "prisma@8.0.0-rc.36",
      "node_modules",
      "prisma",
    );
    await writePrisma(storedPrisma, "8.0.0-rc.36");
    await mkdir(
      path.join(store, "prisma@8.0.0-rc.36", "node_modules", "@prisma"),
      {
        recursive: true,
      },
    );
    await symlink(
      storedToolchain,
      path.join(store, "prisma@8.0.0-rc.36", "node_modules", TOOLCHAIN),
      "dir",
    );
    await mkdir(path.join(app, "node_modules", "@prisma"), { recursive: true });
    await symlink(
      storedToolchain,
      path.join(app, "node_modules", TOOLCHAIN),
      "dir",
    );
    await symlink(
      storedPrisma,
      path.join(app, "node_modules", "prisma"),
      "dir",
    );

    expect(
      await findMismatchedPackageCopies({
        projectDirs: [app],
        shellModuleFile: path.join(
          app,
          "node_modules",
          "prisma",
          "dist",
          "prisma.js",
        ),
        packages: ORM_COMMAND_PACKAGES,
      }),
    ).toEqual([]);
  });

  it("finds none when the project installed nothing", async () => {
    const root = await makeRoot();
    const app = await makeRepository(path.join(root, "app"));
    const globalPrisma = path.join(
      root,
      "global",
      "lib",
      "node_modules",
      "prisma",
    );
    const shell = await writePrisma(globalPrisma, "8.0.0-rc.25");
    await writePackage(
      path.join(globalPrisma, "node_modules", TOOLCHAIN),
      TOOLCHAIN,
      "8.0.0-rc.25",
    );

    expect(
      await findMismatchedPackageCopies({
        projectDirs: [app],
        shellModuleFile: shell,
        packages: ORM_COMMAND_PACKAGES,
      }),
    ).toEqual([]);
  });

  it("ignores a copy above the repository boundary", async () => {
    const root = await makeRoot();
    await writePackage(
      path.join(root, "node_modules", TOOLCHAIN),
      TOOLCHAIN,
      "8.0.0-rc.24",
    );
    const app = await makeRepository(path.join(root, "app"));
    const globalPrisma = path.join(
      root,
      "global",
      "lib",
      "node_modules",
      "prisma",
    );
    const shell = await writePrisma(globalPrisma, "8.0.0-rc.25");
    await writePackage(
      path.join(globalPrisma, "node_modules", TOOLCHAIN),
      TOOLCHAIN,
      "8.0.0-rc.25",
    );

    expect(
      await findMismatchedPackageCopies({
        projectDirs: [path.join(app, "packages", "api")],
        shellModuleFile: shell,
        packages: ORM_COMMAND_PACKAGES,
      }),
    ).toEqual([]);
  });

  it("looks only in the anchor directory when there is no repository", async () => {
    const root = await makeRoot();
    await writePackage(
      path.join(root, "node_modules", TOOLCHAIN),
      TOOLCHAIN,
      "8.0.0-rc.24",
    );
    const app = path.join(root, "app");
    await mkdir(app, { recursive: true });
    const globalPrisma = path.join(
      root,
      "global",
      "lib",
      "node_modules",
      "prisma",
    );
    const shell = await writePrisma(globalPrisma, "8.0.0-rc.25");
    await writePackage(
      path.join(globalPrisma, "node_modules", TOOLCHAIN),
      TOOLCHAIN,
      "8.0.0-rc.25",
    );

    expect(
      await findMismatchedPackageCopies({
        projectDirs: [app],
        shellModuleFile: shell,
        packages: ORM_COMMAND_PACKAGES,
      }),
    ).toEqual([]);
  });

  it("skips a package whose manifest cannot be read", async () => {
    const root = await makeRoot();
    const app = await makeRepository(path.join(root, "app"));
    await mkdir(path.join(app, "node_modules", TOOLCHAIN), { recursive: true });
    await writeFile(
      path.join(app, "node_modules", TOOLCHAIN, "package.json"),
      "{ not json",
      "utf8",
    );
    const globalPrisma = path.join(
      root,
      "global",
      "lib",
      "node_modules",
      "prisma",
    );
    const shell = await writePrisma(globalPrisma, "8.0.0-rc.25");
    await writePackage(
      path.join(globalPrisma, "node_modules", TOOLCHAIN),
      TOOLCHAIN,
      "8.0.0-rc.25",
    );

    expect(
      await findMismatchedPackageCopies({
        projectDirs: [app],
        shellModuleFile: shell,
        packages: ORM_COMMAND_PACKAGES,
      }),
    ).toEqual([]);
  });

  it("resolves the CLI's composer through composer-cli, which carries it", async () => {
    const root = await makeRoot();
    const app = await makeRepository(path.join(root, "app"));
    const globalPrisma = path.join(
      root,
      "global",
      "lib",
      "node_modules",
      "prisma",
    );
    const shell = await writePrisma(globalPrisma, "8.0.0-rc.36");
    const composerCli = await writePackage(
      path.join(globalPrisma, "node_modules", "@prisma", "composer-cli"),
      "@prisma/composer-cli",
      "0.40.0",
    );
    const cliComposer = await writePackage(
      path.join(composerCli, "node_modules", "@prisma", "composer"),
      "@prisma/composer",
      "0.40.0",
    );
    const projectComposer = await writePackage(
      path.join(app, "node_modules", "@prisma", "composer"),
      "@prisma/composer",
      "0.39.0",
    );

    expect(
      await findMismatchedPackageCopies({
        projectDirs: [app],
        shellModuleFile: shell,
        packages: COMPOSER_COMMAND_PACKAGES,
      }),
    ).toEqual([
      {
        name: "@prisma/composer",
        project: { version: "0.39.0", path: projectComposer },
        cli: { version: "0.40.0", path: cliComposer },
      },
    ]);
  });
});

describe("finding a mismatch across several packages and directories", () => {
  it("reports every package that differs", async () => {
    const app = await makeRepository(path.join(await makeRoot(), "app"));
    const prismaDir = path.join(app, "node_modules", "prisma");
    const shell = await writePrisma(prismaDir, "8.0.0-rc.36");
    const projectToolchain = await writePackage(
      path.join(app, "node_modules", TOOLCHAIN),
      TOOLCHAIN,
      "8.0.0-rc.24",
    );
    const projectFramework = await writePackage(
      path.join(app, "node_modules", FRAMEWORK),
      FRAMEWORK,
      "8.0.0-rc.24",
    );
    const cliToolchain = await writePackage(
      path.join(prismaDir, "node_modules", TOOLCHAIN),
      TOOLCHAIN,
      "8.0.0-rc.25",
    );
    const cliFramework = await writePackage(
      path.join(prismaDir, "node_modules", FRAMEWORK),
      FRAMEWORK,
      "8.0.0-rc.25",
    );

    expect(
      await findMismatchedPackageCopies({
        projectDirs: [app],
        shellModuleFile: shell,
        packages: ORM_COMMAND_PACKAGES,
      }),
    ).toEqual([
      {
        name: TOOLCHAIN,
        project: { version: "8.0.0-rc.24", path: projectToolchain },
        cli: { version: "8.0.0-rc.25", path: cliToolchain },
      },
      {
        name: FRAMEWORK,
        project: { version: "8.0.0-rc.24", path: projectFramework },
        cli: { version: "8.0.0-rc.25", path: cliFramework },
      },
    ]);
  });

  it("finds a mismatch seen from any of the project's directories", async () => {
    const repo = await makeRepository(path.join(await makeRoot(), "repo"));
    const prismaDir = path.join(repo, "node_modules", "prisma");
    const shell = await writePrisma(prismaDir, "8.0.0-rc.36");
    await writePackage(
      path.join(repo, "node_modules", TOOLCHAIN),
      TOOLCHAIN,
      "8.0.0-rc.25",
    );
    const app = path.join(repo, "packages", "app");
    const appCopy = await writePackage(
      path.join(app, "node_modules", TOOLCHAIN),
      TOOLCHAIN,
      "8.0.0-rc.24",
    );

    expect(
      await findMismatchedPackageCopies({
        projectDirs: [repo],
        shellModuleFile: shell,
        packages: ORM_COMMAND_PACKAGES,
      }),
    ).toEqual([]);
    expect(
      await findMismatchedPackageCopies({
        projectDirs: [app, repo],
        shellModuleFile: shell,
        packages: ORM_COMMAND_PACKAGES,
      }),
    ).toEqual([
      expect.objectContaining({
        name: TOOLCHAIN,
        project: { version: "8.0.0-rc.24", path: appCopy },
      }),
    ]);
  });
});

describe("the directories the project's packages are loaded from", () => {
  async function writeConfig(dir: string): Promise<void> {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "prisma.config.ts"), "", "utf8");
  }

  it("is each directory with a config file up to the repository root", async () => {
    const repo = await makeRepository(path.join(await makeRoot(), "repo"));
    const app = path.join(repo, "packages", "app");
    await writeConfig(repo);
    await writeConfig(app);
    await mkdir(path.join(app, "src"), { recursive: true });

    expect(projectPackageDirs(path.join(app, "src"), undefined)).toEqual([
      app,
      repo,
    ]);
  });

  it("is the config file's directory in a monorepo package without one", async () => {
    const repo = await makeRepository(path.join(await makeRoot(), "repo"));
    const app = path.join(repo, "packages", "app");
    await mkdir(app, { recursive: true });
    await writeConfig(repo);

    expect(projectPackageDirs(app, undefined)).toEqual([repo]);
  });

  it("is the start directory when there is no config file", async () => {
    const repo = await makeRepository(path.join(await makeRoot(), "repo"));
    const app = path.join(repo, "packages", "app");
    await mkdir(app, { recursive: true });

    expect(projectPackageDirs(app, undefined)).toEqual([app]);
  });

  it("starts at the directory of the file --config names", async () => {
    const repo = await makeRepository(path.join(await makeRoot(), "repo"));
    const tools = path.join(repo, "tools");
    await mkdir(tools, { recursive: true });
    await writeFile(path.join(tools, "orm.config.ts"), "", "utf8");
    await writeConfig(repo);

    expect(projectPackageDirs(repo, "tools/orm.config.ts")).toEqual([
      tools,
      repo,
    ]);
  });
});
