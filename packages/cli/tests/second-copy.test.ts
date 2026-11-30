/**
 * The bin refuses an ORM or Composer command when the project holds a
 * second copy of a Prisma package it loads. These run main() with this
 * checkout's own CLI as the shell, so the CLI's copies are the real
 * ones installed here, and the project's copies are written in a
 * temporary folder.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, symlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { StreamEvent } from "@prisma/cli-engine";
import type { Diagnostic } from "@prisma/cli-engine/protocol";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  composerCommandFamily,
  mountedCommands,
  ormCommandFamily,
} from "../src/cli";
import * as packageCopies from "../src/lib/package-copies";
import { main } from "../src/main";
import type { HostProcess } from "../src/runtime";
import {
  invokedProductFamily,
  mountedPathsOf,
  PRODUCT_FAMILIES,
  secondCopyReplacements,
} from "../src/second-copy";

vi.mock("../src/lib/package-copies", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("../src/lib/package-copies")>();
  return {
    ...original,
    findSecondPackageCopies: vi.fn(original.findSecondPackageCopies),
  };
});

const TOOLCHAIN = "@prisma/orm-toolchain";
const FRAMEWORK = "@prisma/orm-framework";

const requireFromCli = createRequire(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "package.json"),
);

/** The CLI's own toolchain release, read from its installed copy. */
const CLI_TOOLCHAIN_VERSION = (
  requireFromCli(`${TOOLCHAIN}/package.json`) as { version: string }
).version;

/** The real directory of the CLI's own copy of a package. */
async function cliCopyDir(name: string): Promise<string> {
  return await realpath(
    path.dirname(requireFromCli.resolve(`${name}/package.json`)),
  );
}

async function makeRoot(): Promise<string> {
  return await realpath(
    await mkdtemp(path.join(os.tmpdir(), "prisma-second-copy-")),
  );
}

/** A project in its own repository, whose prisma.config.ts writes a
 *  marker file when it is evaluated. */
async function makeProject(): Promise<{ dir: string; marker: string }> {
  const dir = path.join(await makeRoot(), "app");
  await mkdir(path.join(dir, ".git"), { recursive: true });
  const marker = path.join(dir, "config-was-evaluated");
  await writeFile(
    path.join(dir, "prisma.config.ts"),
    `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(marker)}, "");\nexport default {};\n`,
    "utf8",
  );
  return { dir, marker };
}

async function writePackage(
  packageDir: string,
  name: string,
  version: string,
): Promise<void> {
  await mkdir(packageDir, { recursive: true });
  await writeFile(
    path.join(packageDir, "package.json"),
    `${JSON.stringify({ name, version })}\n`,
    "utf8",
  );
}

/** The project installed its own toolchain, at another release than
 *  the CLI carries. */
async function makeProjectWithSecondCopy(): Promise<{
  dir: string;
  marker: string;
  projectCopy: string;
}> {
  const project = await makeProject();
  const projectCopy = path.join(project.dir, "node_modules", TOOLCHAIN);
  await writePackage(projectCopy, TOOLCHAIN, "8.0.0-rc.24");
  return { ...project, projectCopy };
}

/** The project's node_modules links to the CLI's own copies, as a
 *  hoisted install of the project's own prisma would. */
async function makeProjectSharingCliCopies(): Promise<{
  dir: string;
  marker: string;
}> {
  const project = await makeProject();
  await mkdir(path.join(project.dir, "node_modules", "@prisma"), {
    recursive: true,
  });
  await Promise.all(
    [TOOLCHAIN, FRAMEWORK].map(async (name) =>
      symlink(
        await cliCopyDir(name),
        path.join(project.dir, "node_modules", name),
        "dir",
      ),
    ),
  );
  return project;
}

function makeProcess(options: {
  argv: string[];
  cwd: string;
}): HostProcess & { stdoutText: string; stderrText: string } {
  const configHome = path.join(options.cwd, ".config-home");
  const proc = {
    argv: ["node", "bin.js", ...options.argv],
    env: {
      PRISMA_DISABLE_TELEMETRY: "1",
      PRISMA_SKILLS_CHECK: "0",
      NO_UPDATE_NOTIFIER: "1",
      XDG_CONFIG_HOME: configHome,
      APPDATA: configHome,
    },
    cwd: () => options.cwd,
    version: "v22.12.0",
    versions: { node: "22.12.0" },
    platform: "linux",
    arch: "x64",
    stdoutText: "",
    stderrText: "",
    stdout: {
      isTTY: false,
      write(text: string) {
        proc.stdoutText += text;
      },
    },
    stderr: {
      isTTY: false,
      write(text: string) {
        proc.stderrText += text;
      },
    },
    stdin: {
      isTTY: false,
      async *[Symbol.asyncIterator]() {},
    } as unknown as HostProcess["stdin"],
    on: () => proc,
    off: () => proc,
    exit(code: number): never {
      throw new Error(`process.exit(${code})`);
    },
  };
  return proc;
}

function resultFailure(stdoutText: string): Diagnostic {
  const frames = stdoutText
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as StreamEvent);
  const last = frames.at(-1);
  if (last?.kind !== "result" || last.envelope.ok) {
    throw new Error(`expected a failed result frame, got: ${stdoutText}`);
  }
  return last.envelope.error;
}

beforeEach(() => {
  vi.mocked(packageCopies.findSecondPackageCopies).mockClear();
});

const FAMILY_NAMES = new Map([
  [ormCommandFamily, "orm"],
  [composerCommandFamily, "composer"],
]);

describe("which invocations run the check", () => {
  it("gives each product family first words no other mounted command starts with", () => {
    const owners = new Map<string, Set<string>>();
    for (const mountPath of Object.keys(mountedCommands)) {
      const word = mountPath.split(" ")[0] as string;
      const product = PRODUCT_FAMILIES.find((candidate) =>
        mountedPathsOf(candidate.family).includes(mountPath),
      );
      const owner = (product && FAMILY_NAMES.get(product.family)) ?? "other";
      owners.set(word, (owners.get(word) ?? new Set()).add(owner));
    }

    const shared = [...owners].filter(
      ([, families]) =>
        families.size > 1 && (families.has("orm") || families.has("composer")),
    );
    expect(shared).toEqual([]);
  });

  it("finds the family from a product command's path, after leading flags", () => {
    expect(invokedProductFamily(["db", "migrate"])?.family).toBe(
      ormCommandFamily,
    );
    expect(invokedProductFamily(["--config", "x.ts", "deploy"])?.family).toBe(
      composerCommandFamily,
    );
    expect(invokedProductFamily(["auth", "login"])).toBeUndefined();
    expect(invokedProductFamily(["auth", "login", "--", "db"])).toBeUndefined();
  });

  it("never runs the check for a platform command", async () => {
    const { dir } = await makeProjectWithSecondCopy();
    const proc = makeProcess({ argv: ["auth", "login"], cwd: dir });

    await main(proc, () => ({ run: async () => 0 }));

    expect(packageCopies.findSecondPackageCopies).not.toHaveBeenCalled();
  });

  it("runs the check for a product command", async () => {
    const { dir } = await makeProjectWithSecondCopy();
    const proc = makeProcess({ argv: ["db", "migrate"], cwd: dir });

    await main(proc, () => ({ run: async () => 0 }));

    expect(packageCopies.findSecondPackageCopies).toHaveBeenCalledTimes(1);
  });
});

describe("the commands a second copy replaces", () => {
  it("replaces every mounted command of the family, and only those", async () => {
    const { dir } = await makeProjectWithSecondCopy();
    await writePackage(
      path.join(dir, "node_modules", "@prisma", "composer"),
      "@prisma/composer",
      "0.39.0",
    );

    const replacements = await Promise.all(
      PRODUCT_FAMILIES.map((product) =>
        secondCopyReplacements({
          argv: [
            (mountedPathsOf(product.family)[0] as string).split(
              " ",
            )[0] as string,
          ],
          cwd: dir,
        }),
      ),
    );

    for (const [index, product] of PRODUCT_FAMILIES.entries()) {
      const paths = mountedPathsOf(product.family);
      const replaced = replacements[index];
      expect(replaced?.docsBaseUrl).toBe(product.family.docsBaseUrl);
      expect(Object.keys(replaced?.commands ?? {}).sort()).toEqual(
        [...paths].sort(),
      );
      const familyDefs = new Set(Object.values(product.family.commands));
      const mountedFamilyPaths = Object.entries(mountedCommands)
        .filter(([, def]) => familyDefs.has(def))
        .map(([mountPath]) => mountPath);
      expect([...paths].sort()).toEqual(mountedFamilyPaths.sort());
      for (const mountPath of paths) {
        const original = mountedCommands[mountPath];
        const standIn = replaced?.commands[mountPath];
        expect(standIn?.kind).toBe(original?.kind);
        expect(standIn?.help).toBe(original?.help);
        expect(standIn?.args).toBe(original?.args);
        expect(standIn?.needs.config).toBeUndefined();
        expect(standIn?.needs.credentials).toBe(false);
      }
    }
  });

  it("anchors at the directory of the --config file", async () => {
    const { dir } = await makeProjectWithSecondCopy();
    const elsewhere = path.join(await makeRoot(), "elsewhere");
    await mkdir(elsewhere, { recursive: true });

    expect(
      await secondCopyReplacements({ argv: ["db", "migrate"], cwd: elsewhere }),
    ).toBeNull();
    expect(
      await secondCopyReplacements({
        argv: [
          "db",
          "migrate",
          "--config",
          path.relative(elsewhere, path.join(dir, "prisma.config.ts")),
        ],
        cwd: elsewhere,
      }),
    ).not.toBeNull();
  });
});

describe("a product command in a project with a second copy", () => {
  it("fails before evaluating the project's config, naming both copies", async () => {
    const { dir, marker, projectCopy } = await makeProjectWithSecondCopy();
    const proc = makeProcess({ argv: ["migration", "list"], cwd: dir });

    const exitCode = await main(proc);

    expect(exitCode).toBe(2);
    expect(existsSync(marker)).toBe(false);
    expect(proc.stderrText).toContain("CLI.SECOND_PACKAGE_COPY");
    expect(proc.stderrText).toContain(
      `prisma migration list cannot run here: the project uses @prisma/orm-toolchain 8.0.0-rc.24, and this prisma uses ${CLI_TOOLCHAIN_VERSION}.`,
    );
    expect(proc.stderrText).toContain(projectCopy);
    expect(proc.stderrText).toContain(await cliCopyDir(TOOLCHAIN));
    expect(proc.stdoutText).toBe("");
  });

  it("reports the same failure as a --json envelope", async () => {
    const { dir, marker, projectCopy } = await makeProjectWithSecondCopy();
    const proc = makeProcess({ argv: ["db", "migrate", "--json"], cwd: dir });

    const exitCode = await main(proc);

    expect(exitCode).toBe(2);
    expect(existsSync(marker)).toBe(false);
    expect(resultFailure(proc.stdoutText)).toMatchObject({
      code: "CLI.SECOND_PACKAGE_COPY",
      docsUrl:
        "https://www.prisma.io/docs/cli/error-reference/CLI.SECOND_PACKAGE_COPY",
      meta: {
        command: "db migrate",
        packages: [
          {
            name: TOOLCHAIN,
            project: { version: "8.0.0-rc.24", path: projectCopy },
            cli: {
              version: CLI_TOOLCHAIN_VERSION,
              path: await cliCopyDir(TOOLCHAIN),
            },
          },
        ],
      },
      nextActions: [
        {
          kind: "user-choice",
          label: expect.stringContaining("Install prisma in the project"),
        },
      ],
    });
  });

  it("offers the project's own prisma when the project has one", async () => {
    const { dir } = await makeProjectWithSecondCopy();
    await writePackage(
      path.join(dir, "node_modules", "prisma"),
      "prisma",
      "8.0.0-rc.35",
    );
    await writeFile(path.join(dir, "pnpm-lock.yaml"), "", "utf8");
    const proc = makeProcess({ argv: ["db", "migrate", "--json"], cwd: dir });

    await main(proc);

    expect(resultFailure(proc.stdoutText).nextActions).toEqual([
      {
        kind: "run-command",
        label: "Run the project's own prisma instead",
        command: "pnpm exec prisma db migrate",
      },
    ]);
  });

  it("refuses a session command and a server command too", async () => {
    const { dir, marker } = await makeProjectWithSecondCopy();
    await writePackage(
      path.join(dir, "node_modules", "@prisma", "composer"),
      "@prisma/composer",
      "0.39.0",
    );

    const dev = makeProcess({ argv: ["dev", "--json"], cwd: dir });
    expect(await main(dev)).toBe(2);
    expect(resultFailure(dev.stdoutText).code).toBe("CLI.SECOND_PACKAGE_COPY");

    const lsp = makeProcess({ argv: ["lsp", "--stdio"], cwd: dir });
    expect(await main(lsp)).toBe(2);
    expect(lsp.stderrText).toContain("CLI.SECOND_PACKAGE_COPY");
    expect(lsp.stdoutText).toBe("");

    expect(existsSync(marker)).toBe(false);
  });

  it("shows the same help as without a second copy", async () => {
    const { dir } = await makeProjectWithSecondCopy();
    const refused = makeProcess({
      argv: ["db", "migrate", "--help"],
      cwd: dir,
    });
    const plain = makeProcess({
      argv: ["db", "migrate", "--help"],
      cwd: await makeRoot(),
    });

    expect(await main(refused)).toBe(0);
    expect(await main(plain)).toBe(0);
    expect(refused.stdoutText).not.toBe("");
    expect(refused.stdoutText).toBe(plain.stdoutText);
  });
});

describe("a product command where the project's copy is the CLI's own", () => {
  it("is not refused, and goes on to read the project's config", async () => {
    const { dir, marker } = await makeProjectSharingCliCopies();
    const proc = makeProcess({
      argv: ["migration", "list", "--json"],
      cwd: dir,
    });

    await main(proc);

    expect(proc.stdoutText).not.toContain("CLI.SECOND_PACKAGE_COPY");
    expect(existsSync(marker)).toBe(true);
  });

  it("builds the shipped tree unchanged", async () => {
    const { dir } = await makeProjectSharingCliCopies();
    const options: unknown[] = [];
    const proc = makeProcess({ argv: ["db", "migrate"], cwd: dir });

    await main(proc, (built) => {
      options.push(built);
      return { run: async () => 0 };
    });

    expect(options).toEqual([undefined]);
  });
});
