/**
 * The notice for a new app that has `prisma` 8 and `@prisma/client`,
 * Prisma 7's client, as the bin runs it: after the command's output,
 * and silent wherever Prisma 7 may really be in use.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Writable } from "node:stream";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { writeNotice } from "../src/advisory-notice";
import { mountedCommands, ormCommandFamily } from "../src/cli";
import { main } from "../src/main";
import { makeProcess, stubCli, stubMarkdownCli } from "./helpers/bin-process";
import {
  installPackage,
  isolateModuleResolution,
  makeProjectRoot,
  writeWorkspaceConfig,
} from "./helpers/skills-fixture";

isolateModuleResolution();

const NOTICE =
  "This project has Prisma 8 or later, which doesn't use @prisma/client: that package is Prisma 7's client. To set up Prisma ORM and install the packages it needs, run 'prisma orm init --target postgres --authoring psl' (or --target mongodb). After that, remove @prisma/client only if nothing in your code imports it.\n";

const MARKDOWN_NOTICE = `
### Notice
This project has Prisma 8 or later, which doesn't use @prisma/client: that package is Prisma 7's client.
- Set up Prisma ORM and install the packages it needs: \`prisma orm init --target postgres --authoring psl\` (or \`--target mongodb\`)
- After that, remove \`@prisma/client\` only if nothing in your code imports it.
`;

const MISMATCHED_PAIR = {
  dependencies: { "@prisma/client": "^7.10.1", prisma: "^8.0.1" },
};

async function write(
  root: string,
  file: string,
  content: string | object,
): Promise<void> {
  const target = path.join(root, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(
    target,
    typeof content === "string" ? content : JSON.stringify(content),
  );
}

async function makeApp(manifest: object = MISMATCHED_PAIR): Promise<string> {
  const root = await makeProjectRoot("client-check-");
  await write(root, "package.json", manifest);
  return root;
}

async function noticeIn(
  cwd: string,
  options: { argv?: string[]; env?: NodeJS.ProcessEnv } = {},
): Promise<string> {
  const proc = makeProcess({
    cwd,
    ...options,
    env: { PRISMA_SKILLS_CHECK: "0", ...options.env },
  });
  await main(proc, stubCli());
  expect(proc.stdoutText).toBe("");
  return proc.stderrText;
}

describe("the Prisma 7 client notice", () => {
  it.each([
    ["dependencies", MISMATCHED_PAIR],
    ["devDependencies", { devDependencies: MISMATCHED_PAIR.dependencies }],
    [
      "one in each",
      {
        dependencies: { "@prisma/client": "^7.10.1" },
        devDependencies: { prisma: "8.0.1" },
      },
    ],
  ])("fires when the pair is in %s", async (_name, manifest) => {
    expect(await noticeIn(await makeApp(manifest))).toBe(NOTICE);
  });

  it("fires from a folder inside the package", async () => {
    const root = await makeApp();
    await mkdir(path.join(root, ".git"));
    await mkdir(path.join(root, "src"));

    expect(await noticeIn(path.join(root, "src"))).toBe(NOTICE);
  });

  it("does not look for a package past the repository boundary", async () => {
    const root = await makeApp();
    await mkdir(path.join(root, "repo", ".git"), { recursive: true });

    expect(await noticeIn(path.join(root, "repo"))).toBe("");
  });

  it("reads the installed versions when a range names none", async () => {
    const root = await makeApp({
      dependencies: { "@prisma/client": "latest", prisma: "latest" },
    });
    expect(await noticeIn(root)).toBe("");

    await installPackage(root, { name: "prisma", version: "8.0.1" });
    await installPackage(root, { name: "@prisma/client", version: "7.10.1" });
    expect(await noticeIn(root)).toBe(NOTICE);
  });

  it("comes after the command's output and before the skills notice, and keeps the exit code", async () => {
    const root = await makeApp();
    await installPackage(root, {
      name: "prisma",
      version: "8.0.1",
      skills: ["prisma-8"],
    });
    const proc = makeProcess({ cwd: root });

    const exitCode = await main(proc, stubCli(2, "COMMAND-OUTPUT"));

    expect(exitCode).toBe(2);
    expect(proc.stderrText).toContain(
      `COMMAND-OUTPUT\n${NOTICE}Prisma agent skills are out of date`,
    );
  });

  it("is a section on stdout under --format markdown", async () => {
    const proc = makeProcess({
      cwd: await makeApp(),
      argv: ["--help", "--format", "markdown"],
    });

    await main(proc, stubMarkdownCli("# prisma\n"));

    expect(proc.stdoutText).toBe(`# prisma\n${MARKDOWN_NOTICE}`);
    expect(proc.stderrText).toBe("");
  });

  it.each([
    ["stderr", ["--help"]],
    ["stdout", ["--help", "--format", "markdown"]],
  ] as const)("keeps the exit code when the reader has closed %s, as head does", async (stream, argv) => {
    const written: string[] = [];
    const closedPipe = new Writable({
      write(chunk, _encoding, done) {
        written.push(String(chunk));
        done(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
      },
    });
    const proc = {
      ...makeProcess({ cwd: await makeApp(), argv: [...argv] }),
      [stream]: closedPipe,
    };

    const exitCode = await main(proc, stubCli());
    await setImmediate();

    expect(exitCode).toBe(0);
    expect(written.join("")).toContain("This project has Prisma 8");
  });

  it.each([
    [["--help"]],
    [["init"]],
    [["skills", "list"]],
    [["orm", "--help"]],
    [["generate"]],
    [["auth", "whoami", "--", "--json"]],
  ])("fires after %j", async (argv) => {
    expect(await noticeIn(await makeApp(), { argv })).toBe(NOTICE);
  });

  it.each([
    [["orm", "init"]],
    [["--log-level", "debug", "orm", "--format", "human", "init"]],
    [["--version"]],
    [["auth", "whoami", "--quiet"]],
    [["auth", "whoami", "-q"]],
    [["auth", "whoami", "--json"]],
    [["auth", "whoami", "--format", "json"]],
    [["auth", "whoami", "--format=json"]],
  ])("is silent after %j", async (argv) => {
    expect(await noticeIn(await makeApp(), { argv })).toBe("");
  });

  it("is silent in CI", async () => {
    expect(await noticeIn(await makeApp(), { env: { CI: "1" } })).toBe("");
  });
});

describe("the Prisma 7 client notice after the real commands", () => {
  it.each([
    { argv: ["--help"], exitCode: 0, stream: "stdoutText", output: "Workflow" },
    {
      argv: ["generate"],
      exitCode: 2,
      stream: "stderrText",
      output: "CLI.V7_COMMAND",
    },
  ] as const)("$argv", async ({ argv, exitCode, stream, output }) => {
    const proc = makeProcess({
      cwd: await makeApp(),
      argv: [...argv],
      env: { PRISMA_SKILLS_CHECK: "0" },
    });

    expect(await main(proc)).toBe(exitCode);

    expect(proc[stream]).toContain(output);
    expect(proc.stderrText.endsWith(NOTICE)).toBe(true);
    expect(proc.stderrText.split(NOTICE)).toHaveLength(2);
  });
});

describe("a notice whose stream fails", () => {
  it("ignores a closed pipe and nothing else", () => {
    let listener: (error: Error) => void = () => undefined;
    const stderr = {
      write: () => true,
      on: (_event: "error", added: typeof listener) => {
        listener = added;
      },
    };
    writeNotice(
      { argv: [], stdout: stderr, stderr },
      { text: "", markdown: "" },
    );
    const failure = (code: string) => Object.assign(new Error(code), { code });

    expect(() => listener(failure("EPIPE"))).not.toThrow();
    expect(() => listener(failure("EOF"))).not.toThrow();
    expect(() => listener(failure("ENOSPC"))).toThrow("ENOSPC");
  });
});

describe("the Prisma 7 client notice stays silent", () => {
  const withPair = (more: Record<string, string>) => ({
    dependencies: { ...MISMATCHED_PAIR.dependencies, ...more },
  });

  it.each([
    ["only prisma is declared", { dependencies: { prisma: "^8.0.1" } }],
    [
      "only @prisma/client is declared",
      { dependencies: { "@prisma/client": "^7.10.1" } },
    ],
    ["the project's prisma is 7", withPair({ prisma: "^7.10.1" })],
    [
      "prisma is an alias to version 7",
      withPair({ prisma: "npm:@prisma/prisma7@7" }),
    ],
    [
      "Prisma 6 is installed under an alias",
      withPair({ prisma6: "npm:prisma@^6.19.0" }),
    ],
    ["the client is older than 7", withPair({ "@prisma/client": "^6.19.0" })],
    ["@prisma/prisma7 is declared", withPair({ "@prisma/prisma7": "7.10.0" })],
    ["Prisma ORM 8 is set up", withPair({ "@prisma/orm-postgres": "^8.0.1" })],
    [
      "package.json has a prisma field",
      { ...MISMATCHED_PAIR, prisma: { schema: "db/schema.prisma" } },
    ],
  ])("when %s", async (_name, manifest) => {
    expect(await noticeIn(await makeApp(manifest))).toBe("");
  });

  it.each([
    ["prisma generate"],
    ["cd libs/db && prisma generate"],
    ["cd libs/db && npx prisma@7 studio"],
    ["npx prisma@^6.19.0 studio"],
    ["pnpm dlx @prisma/prisma7 studio"],
    ["prisma7 studio"],
    ["npx prisma@latest --no-color validate"],
    ["cd libs/db && prisma migrate dev"],
    ["prisma db push"],
    ["prisma db pull"],
    ["prisma db seed"],
    ["prisma db execute --file seed.sql"],
    ["prisma format"],
    ["prisma generate --config libs/db/prisma.config.ts"],
    ["prisma migrate deploy --config=libs/db/prisma.config.ts"],
    ["prisma db push --schema db/main.prisma"],
  ])("when a script runs %s", async (script) => {
    const root = await makeApp({ ...MISMATCHED_PAIR, scripts: { db: script } });

    expect(await noticeIn(root)).toBe("");
  });

  it.each([
    ["prisma contract emit && nuxt generate"],
    ["prisma deploy"],
    ["npx prisma@8 db migrate"],
    ["prisma db migrate && prisma db verify"],
    ["prisma contract format"],
    ["prisma migration plan"],
    ["prisma skills sync || exit 0"],
    ["prisma orm init --schema-path db/contract.prisma"],
  ])("but not when a script runs %s", async (script) => {
    const root = await makeApp({ ...MISMATCHED_PAIR, scripts: { db: script } });

    expect(await noticeIn(root)).toBe(NOTICE);
  });

  it.each([
    "generate",
    "validate",
    "format",
    "migrate",
    "db pull",
    "db push",
    "db seed",
    "db execute",
  ])("on scripts running %s, which Prisma 8 doesn't have", (command) => {
    const mounted = Object.keys(mountedCommands).filter((path) =>
      `${path} `.startsWith(`${command} `),
    );
    expect(mounted).toEqual([]);
  });

  it("when the installed prisma is 7, whatever package.json says", async () => {
    const root = await makeApp();
    await installPackage(root, { name: "prisma", version: "7.10.1" });

    expect(await noticeIn(root)).toBe("");
  });

  const PRISMA_7_CONFIG =
    'import { defineConfig } from "prisma/config";\nexport default defineConfig({});\n';

  it.each([
    ["prisma/schema.prisma", ""],
    ["schema.prisma", ""],
    ["prisma/schema/user.prisma", ""],
    ["prisma7.config.ts", "definePrismaConfig"],
    ["prisma.config.ts", PRISMA_7_CONFIG],
    ["prisma.config.mjs", PRISMA_7_CONFIG],
    [".config/prisma.ts", PRISMA_7_CONFIG],
    ["prisma.config/index.ts", PRISMA_7_CONFIG],
  ])("when the project has a Prisma 7 %s", async (file, content) => {
    const root = await makeApp();
    await write(root, file, content);

    expect(await noticeIn(root)).toBe("");
  });

  it("but not because of a Prisma 8 config, which it never runs", async () => {
    const root = await makeApp();
    await write(
      root,
      "prisma.config.ts",
      'import { definePrismaConfig } from "prisma/config";\nprocess.exit(1);\n',
    );

    expect(await noticeIn(root)).toBe(NOTICE);
  });

  it("when package.json cannot be parsed", async () => {
    const root = await makeApp();
    await write(root, "package.json", "{");

    expect(await noticeIn(root)).toBe("");
  });

  it("when the folder does not exist", async () => {
    expect(await noticeIn("/nonexistent-project-directory")).toBe("");
  });
});

describe("the Prisma 7 client notice in a workspace", () => {
  async function makeWorkspace(repository = true): Promise<string> {
    const root = await makeApp({ private: true });
    await writeWorkspaceConfig(root, ["packages/*"], { repository });
    await write(root, "packages/app/package.json", MISMATCHED_PAIR);
    await write(root, "packages/db/package.json", { name: "db" });
    return root;
  }

  it("fires when no package uses Prisma ORM", async () => {
    const root = await makeWorkspace();

    expect(await noticeIn(path.join(root, "packages/app"))).toBe(NOTICE);
  });

  it.each([
    ["packages/db/prisma/schema.prisma", ""],
    ["packages/db/package.json", { devDependencies: { prisma: "^7.0.0" } }],
    ["packages/db/package.json", { devDependencies: { prisma: "catalog:" } }],
    ["prisma/schema.prisma", ""],
    [
      "packages/db/package.json",
      { dependencies: { "@prisma/orm-postgres": "^8.0.1" } },
    ],
  ])("is silent when %s is %j", async (file, content) => {
    const root = await makeWorkspace();
    await write(root, file, content);

    expect(await noticeIn(path.join(root, "packages/app"))).toBe("");
  });

  it("is silent at the root when a member has the schema", async () => {
    const root = await makeWorkspace();
    await write(root, "package.json", MISMATCHED_PAIR);
    expect(await noticeIn(root)).toBe(NOTICE);

    await write(root, "packages/db/prisma/schema.prisma", "");
    expect(await noticeIn(root)).toBe("");
  });

  it("fires beside a pnpm-workspace.yaml that only holds settings", async () => {
    const root = await makeApp();
    await write(root, "pnpm-workspace.yaml", "onlyBuiltDependencies: []\n");

    expect(await noticeIn(root)).toBe(NOTICE);
  });

  it("sees the other packages in a copy without .git", async () => {
    const root = await makeWorkspace(false);
    await write(root, "packages/db/prisma/schema.prisma", "");

    expect(await noticeIn(path.join(root, "packages/app"))).toBe("");
  });
});

const EMPTY_FOLDER_ADVICE =
  /in an empty folder, run.*npm create prisma@latest \. -- --yes --template next/i;
const OTHER_FILES_ADVICE =
  /only other files, such as a README, give a new folder name in place of '\.'/;
const APP_WITHOUT_PRISMA_ADVICE =
  /has a package\.json and the app doesn't use Prisma yet, run this [\w ]+: prisma orm init --target postgres --authoring psl .*For MongoDB, use --target mongodb\./;
const APP_ON_PRISMA_7_ADVICE =
  /If the app already uses Prisma 6 or 7, run 'prisma orm init' without these flags: it finds your schema and says how to go on\./;

describe("help for Prisma ORM", () => {
  it.each([
    [["--help"]],
    [["orm", "--help"]],
  ])("%j names orm init and says @prisma/client is not used", async (argv) => {
    const proc = makeProcess({ cwd: await makeProjectRoot(), argv });

    await main(proc);

    const help = `${proc.stdoutText}${proc.stderrText}`.replace(/\s+/g, " ");
    expect(help).toContain("Run 'prisma orm init'");
    expect(help).toContain("Prisma 8 doesn't use @prisma/client");
  });

  it.each([
    [["--help"]],
    [["--help", "--format", "markdown"]],
    [["orm", "--help"]],
    [["orm", "--help", "--format", "markdown"]],
  ])("%j says what to run in an empty folder, one with other files, an app without Prisma and one on Prisma 6 or 7, within 60 lines", async (argv) => {
    const proc = makeProcess({ cwd: await makeProjectRoot(), argv });

    await main(proc);

    const lines = proc.stdoutText.split("\n").slice(0, 60);
    expect(lines.map((line) => line.replace("│", "").trim())).toContain(
      "npm create prisma@latest . -- --yes --template next",
    );
    const prose = lines.join(" ").replace(/[\s│]+/g, " ");
    expect(prose).toMatch(EMPTY_FOLDER_ADVICE);
    expect(prose).toMatch(OTHER_FILES_ADVICE);
    expect(prose).toMatch(APP_WITHOUT_PRISMA_ADVICE);
    expect(prose).toMatch(APP_ON_PRISMA_7_ADVICE);
  });

  it("names only flags that orm init has", () => {
    const flags = ormCommandFamily.commands["orm init"].args.flags;

    expect(flags).toHaveProperty("target");
    expect(flags).toHaveProperty("authoring");
  });
});
