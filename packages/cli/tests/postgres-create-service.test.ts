/**
 * `postgres create --service`: the database goes into prisma.config.ts.
 * The apps are real folders whose node_modules links this repository's
 * Composer packages, so the written file is loaded as a user's is. Only the
 * package manager is a stand-in.
 */
import { existsSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import {
  defineCommandFamily,
  loadConfig,
  type PackageManagerRunner,
  type PackageManagerRunRequest,
} from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { createTestCli, mintTestJwt } from "@prisma/cli-engine/testing";
import { type AppRootNode, Load } from "@prisma/composer";
import { createComposerFamily } from "@prisma/composer-cli/family";
import { createOperationsDouble } from "@prisma/composer-cli/testing";
import { describe, expect, it } from "vitest";
import { cliGroups, platformCommandFamily } from "../src/cli";
import { createDeployCommand } from "../src/commands/deploy/command";
import { deployConfigSection } from "../src/commands/deploy/config";
import { skipEsbuildScript } from "../src/commands/postgres/config-packages";
import { postgresCreateCommand } from "../src/commands/postgres/create";
import { getCliVersion } from "../src/lib/version";
import { printedResult } from "./helpers/printed-result";
import { makeTempCwd } from "./service-testkit";

const requireFromHere = createRequire(import.meta.url);
const COMPOSER_PACKAGES = [
  "@prisma/composer",
  "@prisma/composer-prisma-cloud",
] as const;
const VERSION = getCliVersion();
const COMPOSER_VERSION: string = requireFromHere(
  "@prisma/composer/package.json",
).version;

const SERVER_APP = {
  name: "@acme/shop",
  scripts: { build: "tsc", start: "node dist/server.js" },
  dependencies: { hono: "4.0.0" },
  devDependencies: { typescript: "5.9.3" },
};
const WITH_PRISMA = {
  ...SERVER_APP,
  devDependencies: { prisma: VERSION, typescript: "5.9.3" },
};

type Files = Readonly<Record<string, string>>;

async function write(dir: string, files: Files): Promise<void> {
  await Promise.all(
    Object.entries(files).map(async ([name, text]) => {
      const file = path.join(dir, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text);
    }),
  );
}

async function link(target: string, at: string): Promise<void> {
  await mkdir(path.dirname(at), { recursive: true });
  await rm(at, { force: true });
  await symlink(target, at, "junction");
}

/** Puts `prisma` and Composer into node_modules: side by side as npm does, or each one only where it is listed as pnpm does. */
async function installPackages(
  dir: string,
  layout: "npm" | "pnpm" = "npm",
): Promise<void> {
  const store = path.join(dir, "node_modules/.pnpm/prisma/node_modules");
  const prisma =
    layout === "npm"
      ? path.join(dir, "node_modules/prisma")
      : path.join(store, "prisma");
  await write(prisma, {
    "package.json": JSON.stringify({
      name: "prisma",
      version: VERSION,
      type: "module",
      exports: {
        "./config": "./config.js",
        "./package.json": "./package.json",
      },
    }),
    "config.js":
      "export const definePrismaConfig = (config) => ({ ...config, $prismaConfig: 1 });\n",
  });
  const manifest = JSON.parse(
    await readFile(path.join(dir, "package.json"), "utf8"),
  );
  await Promise.all(
    COMPOSER_PACKAGES.map(async (name) => {
      const real = path.dirname(
        requireFromHere.resolve(`${name}/package.json`),
      );
      if (layout === "pnpm") {
        await link(real, path.join(store, name));
      }
      if (layout === "npm" || manifest.devDependencies?.[name] !== undefined) {
        await link(real, path.join(dir, "node_modules", name));
      }
    }),
  );
  if (layout === "pnpm") {
    await link(prisma, path.join(dir, "node_modules/prisma"));
  }
}

async function app(
  options: {
    manifest?: Record<string, unknown> | null;
    files?: Files;
    installed?: boolean;
  } = {},
): Promise<string> {
  const { manifest = WITH_PRISMA, files = {}, installed = true } = options;
  const dir = await makeTempCwd("postgres-create-service-");
  await mkdir(path.join(dir, ".git"));
  await write(dir, {
    ...(manifest === null
      ? {}
      : { "package.json": `${JSON.stringify(manifest, null, 2)}\n` }),
    ...(files["pnpm-lock.yaml"] === undefined &&
    files["yarn.lock"] === undefined &&
    manifest !== null
      ? { "package-lock.json": "{}\n" }
      : {}),
    ...files,
  });
  if (installed) {
    await installPackages(dir);
  }
  return dir;
}

/** A package manager that installs what package.json lists and rewrites the lockfile. */
function packageManager(
  layout: "npm" | "pnpm" = "npm",
  before?: PackageManagerRunner,
): { runner: PackageManagerRunner; requests: PackageManagerRunRequest[] } {
  const requests: PackageManagerRunRequest[] = [];
  return {
    requests,
    runner: async (request) => {
      requests.push(request);
      const early = await before?.(request);
      if (early !== undefined && early.exitCode !== 0) {
        return early;
      }
      await installPackages(request.cwd, layout);
      await writeFile(
        path.join(
          request.cwd,
          layout === "npm" ? "package-lock.json" : "pnpm-lock.yaml",
        ),
        "written by the install\n",
      );
      return { exitCode: 0, stderr: "" };
    },
  };
}

/** Signed out, with a management API that fails every request. */
function run(
  cwd: string,
  argv: readonly string[],
  runner?: PackageManagerRunner,
) {
  return createTestCli({
    commands: { "postgres create": postgresCreateCommand },
    groups: { postgres: { brief: "Databases" } },
    ...(runner === undefined ? {} : { packageManagerRunner: runner }),
    now: () => new Date(0),
  }).run(["postgres", "create", ...argv], { cwd });
}

/** Every file outside node_modules and .git, with its text. */
async function filesIn(dir: string): Promise<Record<string, string>> {
  const names = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = names
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .filter((name) => !name.startsWith("node_modules"))
    .sort();
  return Object.fromEntries(
    await Promise.all(
      files.map(
        async (name) =>
          [name, await readFile(path.join(dir, name), "utf8")] as const,
      ),
    ),
  );
}

/** Runs the command, expects it to fail, and expects every file to be as it was. */
async function refusal(
  dir: string,
  argv: readonly string[],
  runner?: PackageManagerRunner,
  cwd = dir,
): Promise<string> {
  const before = await filesIn(dir);
  const result = await run(cwd, argv, runner);
  expect(result.exitCode).toBe(2);
  expect(result.stdout).toBe("");
  expect(await filesIn(dir)).toEqual(before);
  // The engine indents the blank lines of a multi-line reason too.
  return result.stderr.replace(/ +$/gm, "");
}

const WRITTEN_CONFIG = `import { config, prismaPostgres, service } from "@prisma/composer-prisma-cloud/control";
import { definePrismaConfig } from "prisma/config";

export default definePrismaConfig({
  deploy: config("shop", {
    web: service({ install: "npm ci", build: "npm run build", start: "npm run start" }),
    database: prismaPostgres({ id: "appDb", migrate: "npx prisma7 migrate deploy" }),
  }),
});
`;

const SHOP_CONFIG = `import { config, service } from "@prisma/composer-prisma-cloud/control";
import { definePrismaConfig } from "prisma/config";

export default definePrismaConfig({
  deploy: config("shop", {
    web: service({ install: "npm ci", build: "npm run build", start: "npm run start" }),
  }),
});
`;

const SHOP_WITH_DATABASE = SHOP_CONFIG.replace(
  "config, service",
  "config, prismaPostgres, service",
).replace(
  "  }),\n});",
  '    database: prismaPostgres({ id: "appDb", migrate: "npx prisma7 migrate deploy" }),\n  }),\n});',
);

const ORM_CONFIG = `import { definePrismaConfig } from "prisma/config";

export default definePrismaConfig({
  skills: {},
});
`;

const PRISMA_7_WITHOUT_CONFIG = {
  "prisma/migrations/0_init/migration.sql": "",
  "node_modules/@prisma/prisma7/package.json":
    '{ "name": "@prisma/prisma7", "version": "7.9.0" }',
};
const PRISMA_7_BESIDE_8 = {
  ...PRISMA_7_WITHOUT_CONFIG,
  "prisma7.config.ts": "",
};

describe("postgres create --service, in an app with no prisma.config.ts", () => {
  it("creates the file and shows it, without signing in or installing", async () => {
    const dir = await app({ files: PRISMA_7_BESIDE_8 });
    const result = await run(dir, ["app-db", "--service", "web"]);

    expect(result.stderr).toBe(`✔ Added database "app-db" to prisma.config.ts.
ℹ The database does not exist yet. The next deploy creates it.
ℹ If web already has a DATABASE_URL variable, the deploy replaces it. The app then uses the new, empty database, and no data is moved.

Created prisma.config.ts
   1 + import { config, prismaPostgres, service } from "@prisma/composer-prisma-cloud/control";
   2 + import { definePrismaConfig } from "prisma/config";
   3 +
   4 + export default definePrismaConfig({
   5 +   deploy: config("shop", {
   6 +     web: service({ install: "npm ci", build: "npm run build", start: "npm run start" }),
   7 +     database: prismaPostgres({ id: "appDb", migrate: "npx prisma7 migrate deploy" }),
   8 +   }),
   9 + });

project:    shop (name from package.json)
address:    @shop.appDb
variables:  DATABASE_URL, DATABASE_URL_POOLED on web
migrate:    npx prisma7 migrate deploy (found prisma/migrations; runs on every deploy)

ℹ prisma deploy now takes the install, build and start commands from prisma.config.ts. Change them there.
→ Create the database and deploy web: prisma deploy
`);
    expect(result.stdout).toBe("prisma.config.ts\tcreated\n");
    expect(result.exitCode).toBe(0);
    expect((await filesIn(dir))["prisma.config.ts"]).toBe(WRITTEN_CONFIG);
  });

  it("prints what it did under --json", async () => {
    const dir = await app({ files: PRISMA_7_BESIDE_8 });
    const result = await run(dir, ["app-db", "--service", "web", "--json"]);

    expect(printedResult(result.stdout)).toEqual({
      target: "config",
      changed: true,
      service: { name: "web" },
      database: { name: "appDb", address: "shop.appDb" },
      variables: [{ key: "DATABASE_URL" }, { key: "DATABASE_URL_POOLED" }],
      migrate: "npx prisma7 migrate deploy",
      filesWritten: ["prisma.config.ts"],
    });
    expect(result.envelope?.nextActions).toEqual([
      {
        kind: "run-command",
        label: "Create the database and deploy web",
        command: "prisma deploy",
      },
    ]);
  });

  it("takes the key from the variable, and leaves out an id that equals the key", async () => {
    const dir = await app();
    const result = await run(dir, [
      "orders",
      "--service",
      "web",
      "--variable",
      "ORDERS_URL",
      "--json",
    ]);

    expect(printedResult(result.stdout).variables).toEqual([
      { key: "ORDERS_URL" },
      { key: "ORDERS_URL_POOLED" },
    ]);
    expect((await filesIn(dir))["prisma.config.ts"]).toContain(
      "\n    orders: prismaPostgres(),\n",
    );
  });

  it("names the app after the folder when package.json has no name", async () => {
    const { name: _, ...unnamed } = WITH_PRISMA;
    const dir = await app({ manifest: unnamed });
    const result = await run(dir, ["app-db", "--service", "web"]);

    expect(result.stderr).toContain(
      `project:    ${path.basename(dir)} (name from the folder)`,
    );
  });

  it.each<[string, Record<string, unknown>]>([
    ["a server with a build", WITH_PRISMA],
    [
      "a server with no build script",
      { ...WITH_PRISMA, scripts: { start: "node server.js" } },
    ],
    [
      "a Next.js app with a start script",
      {
        ...WITH_PRISMA,
        dependencies: { next: "16.0.0" },
        scripts: { build: "next build", start: "next start" },
      },
    ],
  ])("deploys the same Service as before the file existed: %s", async (_, manifest) => {
    const dir = await app({ manifest });
    const before = await deployedService(dir);

    const result = await run(dir, ["app-db", "--service", "web"]);

    expect(result.exitCode).toBe(0);
    expect(await filesIn(dir)).toHaveProperty(["prisma.config.ts"]);
    expect(await deployedService(dir)).toEqual(before);
    expect(before.address).toBe("shop.web");
  });

  it("finds the start of an app with no start script and no build in its source, as a deploy does", async () => {
    const server = await app({
      manifest: { ...WITH_PRISMA, scripts: {} },
      files: { "src/server.ts": "" },
    });
    const site = await app({
      manifest: { ...WITH_PRISMA, scripts: {} },
      files: { "index.html": "" },
    });
    await run(server, ["app-db", "--service", "web"]);
    await run(site, ["app-db", "--service", "web"]);

    expect(await deployedService(server)).toMatchObject({
      build: { install: "npm ci", build: null, start: "bun src/server.ts" },
    });
    expect(await deployedService(site)).toMatchObject({
      build: { install: "npm ci", build: null, static: "." },
    });
  });
});

/** The Service that `prisma deploy` hands to Composer in this folder. */
async function deployedService(cwd: string) {
  const double = createOperationsDouble({
    deploy: ok({
      summary: { app: "shop", findings: { unset: [] }, nodes: [] },
      durationMs: 1,
    }),
  });
  const deploy = createDeployCommand(
    createComposerFamily({ operations: double.operations }).commands.deploy,
  );
  const loaded = await loadConfig(cwd, undefined, VERSION);
  expect(loaded.diagnostics).toEqual([]);
  const result = await createTestCli({
    commandFamilies: [
      platformCommandFamily,
      defineCommandFamily({
        configSection: deployConfigSection,
        commands: { deploy },
      }),
    ],
    commands: { deploy },
    groups: { deploy: cliGroups.deploy },
    config: loaded.files[0]?.sections ?? {},
    environmentCredential: {
      token: mintTestJwt({ sub: "usr_1", workspace_id: "1" }),
      refreshToken: undefined,
      expiresAt: undefined,
    },
  }).run(["deploy"], { cwd });
  expect(result.stderr).not.toContain("✘");
  const { app: root } = double.calls.deploy[0]?.config.value as {
    app?: AppRootNode;
  };
  if (root === undefined) {
    throw new Error("the deploy got no app");
  }
  const [service] = Load(root).nodes.filter(
    ({ node }) => node.kind === "service",
  );
  const { dir: _, ...build } = (
    service?.node as unknown as { build: { dir: string } }
  ).build;
  return { address: service?.id, build };
}

describe("postgres create --service: the packages prisma.config.ts imports", () => {
  it("adds prisma at this CLI's version when it does not resolve, and shows every changed file", async () => {
    const dir = await app({ manifest: SERVER_APP, installed: false });
    const { runner, requests } = packageManager();
    const result = await run(dir, ["app-db", "--service", "web"], runner);

    expect(requests.map(({ file, args }) => [file, ...args])).toEqual([
      ["npm", "install"],
    ]);
    expect(result.stderr).toBe(`▸ npm install
✔ npm install
✔ Added database "app-db" to prisma.config.ts.
ℹ The database does not exist yet. The next deploy creates it.
ℹ If web already has a DATABASE_URL variable, the deploy replaces it. The app then uses the new, empty database, and no data is moved.
⚠ No Prisma migrations were found, so the deploy creates an empty database.

Edited package.json
  11 +     "prisma": "${VERSION}",

Edited package-lock.json (by npm install)

Created prisma.config.ts
   1 + import { config, prismaPostgres, service } from "@prisma/composer-prisma-cloud/control";
   2 + import { definePrismaConfig } from "prisma/config";
   3 +
   4 + export default definePrismaConfig({
   5 +   deploy: config("shop", {
   6 +     web: service({ install: "npm ci", build: "npm run build", start: "npm run start" }),
   7 +     database: prismaPostgres({ id: "appDb" }),
   8 +   }),
   9 + });

project:    shop (name from package.json)
address:    @shop.appDb
variables:  DATABASE_URL, DATABASE_URL_POOLED on web
migrate:    none

ℹ prisma deploy now takes the install, build and start commands from prisma.config.ts. Change them there.
→ To run migrations on every deploy, set migrate: "<command>" on database in prisma.config.ts.
→ Create the database and deploy web: prisma deploy
`);
    expect(result.stdout).toBe(
      "package.json\tedited\npackage-lock.json\tedited\nprisma.config.ts\tcreated\n",
    );
  });

  it("lists the installed packages under --json", async () => {
    const dir = await app({ manifest: SERVER_APP, installed: false });
    const result = await run(
      dir,
      ["app-db", "--service", "web", "--json"],
      packageManager().runner,
    );

    expect(printedResult(result.stdout)).toMatchObject({
      filesWritten: ["package.json", "package-lock.json", "prisma.config.ts"],
      packagesInstalled: {
        status: "installed",
        devDeps: [`prisma@${VERSION}`],
      },
    });
  });

  it("states the install command that the new lockfile gives", async () => {
    const dir = await app({
      manifest: { name: "shop", scripts: { start: "node server.js" } },
      installed: false,
    });
    await run(dir, ["app-db", "--service", "web"], packageManager().runner);

    expect((await filesIn(dir))["prisma.config.ts"]).toContain(
      'web: service({ install: "npm ci", build: null, start: "npm run start" }),',
    );
  });

  it("adds the Composer packages in the same install with pnpm, which hides what prisma depends on", async () => {
    const dir = await app({
      manifest: SERVER_APP,
      files: { "pnpm-lock.yaml": "" },
      installed: false,
    });
    const { runner, requests } = packageManager("pnpm");
    const result = await run(dir, ["app-db", "--service", "web"], runner);

    expect(requests).toHaveLength(1);
    expect(result.stderr).toContain(`Edited package.json
  11 +     "@prisma/composer": "${COMPOSER_VERSION}",
  12 +     "@prisma/composer-prisma-cloud": "${COMPOSER_VERSION}",
  13 +     "prisma": "${VERSION}",

Edited pnpm-lock.yaml (by pnpm install)
`);
    expect(result.exitCode).toBe(0);
  });

  it("adds the Composer packages at the versions of the installed prisma", async () => {
    const dir = await app({
      files: { "pnpm-lock.yaml": "" },
      installed: false,
    });
    await installPackages(dir, "pnpm");
    const composer = path.join(
      dir,
      "node_modules/.pnpm/prisma/node_modules/@prisma/composer",
    );
    await rm(composer);
    await write(composer, {
      "package.json": '{ "name": "@prisma/composer", "version": "0.99.0" }',
    });
    const { runner } = packageManager("pnpm", async ({ cwd }) => {
      await rm(path.join(cwd, "node_modules"), { recursive: true });
      return { exitCode: 0, stderr: "" };
    });
    await run(dir, ["app-db", "--service", "web"], runner);

    expect(
      JSON.parse((await filesIn(dir))["package.json"] ?? "").devDependencies,
    ).toEqual({
      "@prisma/composer": "0.99.0",
      "@prisma/composer-prisma-cloud": COMPOSER_VERSION,
      prisma: VERSION,
      typescript: "5.9.3",
    });
  });

  it("installs without changing package.json when it lists prisma already", async () => {
    const dir = await app({ installed: false });
    const { runner, requests } = packageManager();
    const result = await run(dir, ["app-db", "--service", "web"], runner);

    expect(requests).toHaveLength(1);
    expect(result.stdout).toBe(
      "package-lock.json\tedited\nprisma.config.ts\tcreated\n",
    );
  });

  it("puts the files back when the install fails", async () => {
    const dir = await app({ manifest: SERVER_APP, installed: false });
    const { runner } = packageManager("npm", async ({ cwd }) => {
      await writeFile(path.join(cwd, "package-lock.json"), "half written");
      return { exitCode: 1, stderr: "npm error code ERESOLVE" };
    });

    expect(await refusal(dir, ["app-db", "--service", "web"], runner)).toBe(
      `▸ npm install
✘ npm install
✘ [CLI.PACKAGE_MANAGER_FAILED] Installing packages with npm failed.
  why: npm exited with code 1.
       package.json was put back as it was, and prisma.config.ts was not created.
→ See the full error: npm install --save-dev prisma@${VERSION}
→ When the install works, run this again: prisma postgres create app-db --service web
`,
    );
  });

  it("adds prisma again after a failed install left it in node_modules", async () => {
    const dir = await app({ manifest: SERVER_APP });
    await run(dir, ["app-db", "--service", "web"], packageManager().runner);

    expect((await filesIn(dir))["package.json"]).toContain(
      `"prisma": "${VERSION}"`,
    );
  });

  it("skips esbuild's install script when pnpm stops on it, and installs again", async () => {
    const dir = await app({
      manifest: SERVER_APP,
      files: { "pnpm-lock.yaml": "" },
      installed: false,
    });
    const { runner, requests } = packageManager("pnpm", async ({ cwd }) =>
      existsSync(path.join(cwd, "pnpm-workspace.yaml"))
        ? { exitCode: 0, stderr: "" }
        : {
            exitCode: 1,
            stderr:
              "Error: ERR_PNPM_IGNORED_BUILDS\n  Ignored build scripts: esbuild@0.28.2",
          },
    );
    const result = await run(dir, ["app-db", "--service", "web"], runner);

    expect(requests).toHaveLength(2);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(`Created pnpm-workspace.yaml
   1 + allowBuilds:
   2 +   esbuild: false
`);
  });

  it.each([
    ["", "allowBuilds:\n  esbuild: false\n"],
    [
      "packages:\n  - a # b",
      "packages:\n  - a # b\nallowBuilds:\n  esbuild: false\n",
    ],
    [
      "allowBuilds:\n    sharp: true\ncatalog:\n  esbuild: 0.28.0\n",
      "allowBuilds:\n    esbuild: false\n    sharp: true\ncatalog:\n  esbuild: 0.28.0\n",
    ],
    [
      "allowBuilds:\n  esbuild: set this to true or false\n",
      "allowBuilds:\n  esbuild: false\n",
    ],
    ["allowBuilds: { sharp: true }\n", undefined],
  ])("changes only esbuild's line in pnpm-workspace.yaml: %j", (text, expected) => {
    expect(skipEsbuildScript(text)).toBe(expected);
  });
});

describe("postgres create --service: prisma.config.ts changes during the install", () => {
  it.each([
    ["is created", {}],
    ["is edited", { "prisma.config.ts": SHOP_CONFIG }],
  ])("keeps the change when the file %s", async (_, files) => {
    const dir = await app({ files });
    await rm(path.join(dir, "node_modules/@prisma/composer"));
    const own = `// mine\n${SHOP_CONFIG}`;
    const { runner } = packageManager("npm", async () => {
      await write(dir, { "prisma.config.ts": own });
      return { exitCode: 0, stderr: "" };
    });
    const result = await run(dir, ["app-db", "--service", "web"], runner);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(
      "[CONFIG.FILE_CHANGED] prisma.config.ts changed while this command was running, so it was not written.",
    );
    expect(await filesIn(dir)).toEqual({
      "package.json": `${JSON.stringify(WITH_PRISMA, null, 2)}\n`,
      "package-lock.json": "{}\n",
      "prisma.config.ts": own,
    });
  });
});

describe("postgres create --service: the packages Yarn leaves out", () => {
  it("adds what the ORM package needs from the app, except what is optional or there", async () => {
    const dir = await app({
      files: {
        "yarn.lock": "",
        "node_modules/@prisma/orm-postgres/package.json": JSON.stringify({
          name: "@prisma/orm-postgres",
          version: "8.0.1",
          peerDependencies: { pg: "^8.22.0", prisma: "*", typescript: ">=5.9" },
          peerDependenciesMeta: { typescript: { optional: true } },
        }),
      },
    });
    const installs: string[] = [];
    const result = await run(
      dir,
      ["app-db", "--service", "web"],
      async ({ file }) => {
        installs.push(file);
        await write(dir, {
          "node_modules/pg/package.json":
            '{ "name": "pg", "version": "8.23.1" }',
        });
        return { exitCode: 0, stderr: "" };
      },
    );
    expect(result.exitCode).toBe(0);
    expect(installs).toEqual(["yarn"]);
    expect(
      JSON.parse((await filesIn(dir))["package.json"] ?? "").devDependencies,
    ).toEqual({ pg: "^8.22.0", ...WITH_PRISMA.devDependencies });
  });
});

describe("postgres create --service, in an app that tsc compiles", () => {
  const BUILD = '{ "extends": "./tsconfig.json", "exclude": ["dist"] }';

  it.each([
    ["tsconfig.json", { "tsconfig.json": "{}" }],
    [
      "tsconfig.build.json",
      { "tsconfig.json": "{}", "tsconfig.build.json": BUILD },
    ],
  ])("says that %s also takes in prisma.config.ts", async (name, files) => {
    const dir = await app({ files });
    const { stderr } = await run(dir, ["app-db", "--service", "web"]);
    expect(stderr).toContain(
      `⚠ With ${name}, tsc now also compiles prisma.config.ts. This can break the build or change its output folder.\n`,
    );
    expect(stderr).toContain(
      `→ Add "prisma.config.ts" to "exclude" in ${name}, and keep node_modules and the output folder in that list.\n`,
    );
  });

  it.each([
    ['{ "include": ["**/*.ts"] }', "tsc"],
    ['{ "include": ["src", "./*.ts"] }', "tsc"],
    ["{}", "tsc && tsc --noEmit"],
  ])("warns with tsconfig %s and build %s", async (tsconfig, build) => {
    const dir = await app({
      manifest: { ...WITH_PRISMA, scripts: { build, start: "node server.js" } },
      files: { "tsconfig.json": tsconfig },
    });
    const { stderr } = await run(dir, ["app-db", "--service", "web"]);
    expect(stderr).toContain("⚠ With tsconfig.json, tsc now also compiles");
  });

  it.each([
    ["include", '{ "include": ["src"] }', "tsc"],
    ["exclude with the file", '{ "exclude": ["prisma.config.ts"] }', "tsc"],
    ["only a type check", "{}", "tsc --noEmit && vite build"],
    ["noEmit", '{ "compilerOptions": { "noEmit": true } }', "tsc"],
  ])("says nothing with %s", async (_, tsconfig, build) => {
    const dir = await app({
      manifest: { ...WITH_PRISMA, scripts: { build, start: "node server.js" } },
      files: { "tsconfig.json": tsconfig },
    });
    const { stderr } = await run(dir, ["app-db", "--service", "web"]);
    expect(stderr).toContain("Created prisma.config.ts");
    expect(stderr).not.toContain("tsc");
  });
});

describe("postgres create --service: refusals leave every file as it was", () => {
  it("knows only the Service web when there is no prisma.config.ts", async () => {
    expect(
      await refusal(await app(), ["app-db", "--service", "api"]),
    ).toBe(`✘ [SERVICE.SELECTION_INVALID] There is no Service "api" here.
  why: Without a prisma.config.ts, this folder deploys as one Service named "web". No file was changed.
→ Use web: prisma postgres create app-db --service web
`);
  });

  it("refuses a folder with no app", async () => {
    const dir = await app({ manifest: null, installed: false });
    expect(
      await refusal(dir, ["app-db", "--service", "web"]),
    ).toBe(`✘ [DEPLOY.SERVICE_NO_START] This folder has no app to deploy.
  why: ${dir} has no prisma.config.ts, no package.json and no file to start. No file was changed.
→ Run the command again in your app's folder.
`);
  });

  it.each([
    ["no start script", { build: "nuxt build" }],
    [
      "a start script that runs a development server",
      { build: "tsc", start: "vite" },
    ],
  ])("runs no build to find the start: %s", async (_, scripts) => {
    const dir = await app({ manifest: { ...WITH_PRISMA, scripts } });
    expect(
      await refusal(dir, ["app-db", "--service", "web"]),
    ).toBe(`✘ [DEPLOY.SERVICE_NO_START] No start command was found for this folder.
  why: package.json has no start script that runs the Service in production. No file was changed.
→ Add a start script to package.json, such as "start": "node dist/server.js", then run the command again.
`);
  });

  it("refuses a Next.js app with no start script", async () => {
    const dir = await app({
      manifest: {
        ...WITH_PRISMA,
        dependencies: { next: "16.0.0" },
        scripts: { build: "next build" },
      },
    });
    expect(
      await refusal(dir, ["app-db", "--service", "web"]),
    ).toBe(`✘ [DEPLOY.SERVICE_NO_START] This Next.js app has no start script.
  why: prisma deploy can deploy it without one, but prisma.config.ts needs a start command. No file was changed.
→ Add "start": "next start" to the scripts in package.json, then run the command again.
`);
  });

  it.each([
    [7, "^7.4.0", {}],
    [6, "^6.19.0", {}],
    // The config of Prisma 7 fails to load here.
    [7, "^7.5.0", { "prisma.config.ts": 'throw new Error("not Prisma 8");' }],
  ])("refuses an app that uses Prisma %i (%s)", async (major, range, files: Files) => {
    const dir = await app({
      manifest: { ...SERVER_APP, devDependencies: { prisma: range } },
      files,
      installed: false,
    });
    expect(
      await refusal(dir, ["app-db", "--service", "web"]),
    ).toBe(`✘ [CONFIG.PRISMA_VERSION_UNSUPPORTED] This app uses Prisma ${major}, and prisma.config.ts needs Prisma 8.
  why: package.json lists "prisma": "${range}". No file was changed.
→ Set up Prisma 8 in this app, then run the command again: https://www.prisma.io/docs/guides/upgrade-prisma-orm/postgresql
`);
  });

  it.each([
    ["ORDERS_DB_URL", "ORDERSDB_URL"],
    ["orders_url", "ORDERS_URL"],
    ["ORDERS", "ORDERS_URL"],
    ["1_URL", "DATABASE_URL"],
  ])("refuses the variable %s and names one that works", async (variable, suggestion) => {
    expect(
      await refusal(await app(), [
        "orders",
        "--service",
        "web",
        "--variable",
        variable,
      ]),
    ).toBe(`✘ [VARIABLE.KEY_INVALID] ${variable} can't be used for a database in prisma.config.ts.
  why: The name must be letters and digits followed by _URL, such as ORDERS_URL. No file was changed.
→ Use ${suggestion}: prisma postgres create orders --service web --variable ${suggestion}
`);
  });

  it("refuses the variable that holds the Service's own URL", async () => {
    expect(
      await refusal(await app(), [
        "orders",
        "--service",
        "web",
        "--variable",
        "WEB_URL",
      ]),
    ).toBe(`✘ [VARIABLE.ALREADY_EXISTS] WEB_URL already belongs to Service "web".
  why: The deploy gives every Service the URL of web in WEB_URL. No file was changed.
→ Use another variable: prisma postgres create orders --service web --variable ORDERS_URL
`);
  });

  it("refuses the Service's name as the database's name", async () => {
    expect(await refusal(await app(), ["web", "--service", "web"])).toContain(
      "[POSTGRES.NAME_TAKEN]",
    );
  });

  it("refuses a name with no letter or digit", async () => {
    expect(
      await refusal(await app(), ["--service", "web", "--", "--"]),
    ).toContain("[POSTGRES.NAME_INVALID]");
  });

  it("does not write a file that Composer refuses, and says why", async () => {
    const error = await refusal(await app(), [
      "orders",
      "--service",
      "web",
      "--variable",
      "COMPOSER_URL",
    ]);
    expect(error).toContain("[CONFIG.EDIT_INVALID]");
    expect(error).toContain("COMPOSER_");
  });

  it("asks for a package.json when only a server file is there", async () => {
    const dir = await app({
      manifest: null,
      files: { "server.js": "" },
      installed: false,
    });
    expect(await refusal(dir, ["app-db", "--service", "web"])).toContain(
      "[CONFIG.PACKAGE_JSON_MISSING]",
    );
  });

  it.each([
    ["--region", "eu-central-1"],
    ["--project", "proj_1"],
    ["--branch", "main"],
  ])("refuses %s", async (flag, value) => {
    expect(
      await refusal(await app(), ["app-db", "--service", "web", flag, value]),
    ).toBe(`✘ [CLI.INVALID_ARGUMENTS] ${flag} can't be used with --service.
  why: The next deploy creates the database, in the project's region. No file was changed.
→ Run it without ${flag}: prisma postgres create app-db --service web
`);
  });

  it("refuses --variable without --service", async () => {
    expect(
      await refusal(await app(), ["orders", "--variable", "ORDERS_URL"]),
    ).toBe(`✘ [CLI.INVALID_ARGUMENTS] --variable needs --service.
  why: --variable names the variable that a Service reads the database URL from. No database was created.
→ Name the Service: prisma postgres create orders --service '<service>' --variable ORDERS_URL
`);
  });

  it("still needs a sign-in without --service", async () => {
    expect(await refusal(await app(), ["app-db"])).toContain(
      "[CLI.CREDENTIALS_REQUIRED] You must be signed in to run this command.",
    );
  });

  // Windows and root ignore a read-only mode on a folder.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "says so when the folder can't be written",
    async () => {
      const dir = await app({ files: { "package-lock.json": "{}" } });
      await chmod(path.join(dir, "package-lock.json"), 0o444);
      await chmod(dir, 0o555);
      try {
        expect(await refusal(dir, ["app-db", "--service", "web"])).toContain(
          "[CONFIG.FILE_UNWRITABLE] prisma.config.ts can't be written.",
        );
      } finally {
        await chmod(dir, 0o755);
      }
    },
  );
});

describe("postgres create --service: the migrate command", () => {
  const PRODUCTION_REF = { "migrations/app/refs/production.json": "{}" };

  it.each([
    ["npx prisma7 migrate deploy", PRISMA_7_BESIDE_8],
    [
      "npx prisma7 migrate deploy",
      { ...PRISMA_7_WITHOUT_CONFIG, ".config/prisma7.mts": "" },
    ],
    [
      'npx prisma db migrate --to production --db "$DATABASE_URL"',
      PRODUCTION_REF,
    ],
    [
      'yarn run prisma db migrate --to production --db "$DATABASE_URL"',
      { ...PRODUCTION_REF, "yarn.lock": "" },
    ],
  ])("is %j when the project shows it", async (migrate, files) => {
    const dir = await app({ files });
    const result = await run(dir, ["app-db", "--service", "web", "--json"]);
    expect(printedResult(result.stdout)).toMatchObject({ migrate });
    const { files: loaded, diagnostics } = await loadConfig(
      dir,
      undefined,
      VERSION,
    );
    expect(diagnostics).toEqual([]);
    expect(loaded).toHaveLength(1);
  });

  it.each([
    [
      "prisma/migrations was found, but not the package @prisma/prisma7",
      { "prisma/migrations/0_init/migration.sql": "" },
    ],
    [
      "prisma/migrations was found, but not prisma7.config.ts",
      PRISMA_7_WITHOUT_CONFIG,
    ],
    [
      "migrations/app was found, but not migrations/app/refs/production.json",
      { "migrations/app/0_init/migration.ts": "" },
    ],
  ])("is left out, and the output says why: %s", async (reason, files) => {
    const dir = await app({ files });
    const result = await run(dir, ["app-db", "--service", "web"]);
    expect(result.stderr).toContain(
      `⚠ ${reason}, so the deploy creates an empty database.`,
    );
    expect((await filesIn(dir))["prisma.config.ts"]).toContain(
      'database: prismaPostgres({ id: "appDb" }),',
    );
  });
});

describe("postgres create --service, in an app with a prisma.config.ts", () => {
  it("adds the database to the list and shows the changed lines", async () => {
    const dir = await app({
      files: { ...PRISMA_7_BESIDE_8, "prisma.config.ts": SHOP_CONFIG },
    });
    const result = await run(dir, ["app-db", "--service", "web"]);

    expect(result.stderr).toBe(`✔ Added database "app-db" to prisma.config.ts.
ℹ The database does not exist yet. The next deploy creates it.
ℹ If web already has a DATABASE_URL variable, the deploy replaces it. The app then uses the new, empty database, and no data is moved.

Edited prisma.config.ts
   1 - import { config, service } from "@prisma/composer-prisma-cloud/control";
   1 + import { config, prismaPostgres, service } from "@prisma/composer-prisma-cloud/control";
   7 +     database: prismaPostgres({ id: "appDb", migrate: "npx prisma7 migrate deploy" }),

address:    @shop.appDb
variables:  DATABASE_URL, DATABASE_URL_POOLED on web
migrate:    npx prisma7 migrate deploy (found prisma/migrations; runs on every deploy)

→ Create the database and deploy web: prisma deploy
`);
    expect(result.stdout).toBe("prisma.config.ts\tedited\n");
    expect((await filesIn(dir))["prisma.config.ts"]).toBe(SHOP_WITH_DATABASE);
  });

  it("names every Service of the file, because each one gets the variables", async () => {
    const dir = await app({
      files: {
        "prisma.config.ts": SHOP_CONFIG.replace(
          "    web:",
          '    api: service({ install: null, build: null, start: "node api.js", dir: "api" }),\n    web:',
        ),
      },
    });
    const result = await run(dir, ["app-db", "--service", "web"]);
    expect(result.stderr).toContain(
      "variables:  DATABASE_URL, DATABASE_URL_POOLED on api and web (every Service in the file gets them)\n",
    );
    expect(result.stderr).toContain(
      "ℹ If api or web already has a DATABASE_URL variable, the deploy replaces it. The app then uses the new, empty database, and no data is moved.\n",
    );
    expect(result.stderr).toContain(
      "→ Create the database and deploy api and web: prisma deploy\n",
    );
  });

  it("gives the second database no migrate command, because the migrations belong to the first", async () => {
    const dir = await app({
      files: { ...PRISMA_7_BESIDE_8, "prisma.config.ts": SHOP_WITH_DATABASE },
    });
    const result = await run(dir, [
      "orders",
      "--service",
      "web",
      "--variable",
      "ORDERS_URL",
    ]);
    expect(result.stderr).toBe(`✔ Added database "orders" to prisma.config.ts.
ℹ The database does not exist yet. The next deploy creates it.
ℹ If web already has a ORDERS_URL variable, the deploy replaces it. The app then uses the new, empty database, and no data is moved.

Edited prisma.config.ts
   8 +     orders: prismaPostgres(),

address:    @shop.orders
variables:  ORDERS_URL, ORDERS_URL_POOLED on web
migrate:    none (prisma/migrations already belongs to @shop.appDb)

→ To run migrations on every deploy, set orders: prismaPostgres({ migrate: "<command>" }) in prisma.config.ts.
→ Create the database and deploy web: prisma deploy
`);
  });

  it("does not claim migrations for a database whose entry has no migrate command", async () => {
    const dir = await app({
      files: {
        ...PRISMA_7_BESIDE_8,
        "prisma.config.ts": SHOP_WITH_DATABASE.replace(
          ', migrate: "npx prisma7 migrate deploy"',
          "",
        ),
      },
    });
    const result = await run(dir, [
      "orders",
      "--service",
      "web",
      "--variable",
      "ORDERS_URL",
    ]);
    expect(result.stderr).toContain(
      "migrate:    none (prisma/migrations may belong to @shop.appDb)\n",
    );
  });

  it("moves the service section into a new deploy section, and the same app is deployed", async () => {
    const dir = await app({
      files: {
        "migrations/app/refs/production.json": "{}",
        "prisma.config.ts": `import { definePrismaConfig } from "prisma/config";

// The app.
export default definePrismaConfig({
  service: { start: "node dist/other.js", port: 8080 }, // Port of the server.
});
`,
      },
    });
    const before = await deployedService(dir);
    const result = await run(dir, ["app-db", "--service", "web"]);

    expect(result.stderr).toBe(`✔ Added database "app-db" to prisma.config.ts.
ℹ The database does not exist yet. The next deploy creates it.
ℹ If web already has a DATABASE_URL variable, the deploy replaces it. The app then uses the new, empty database, and no data is moved.

Edited prisma.config.ts
   1 + import { config, prismaPostgres, service } from "@prisma/composer-prisma-cloud/control";
   5 -   service: { start: "node dist/other.js", port: 8080 }, // Port of the server.
   6 +   deploy: config("shop", {
   7 +     web: service({
   8 +       install: "npm ci",
   9 +       build: "npm run build",
  10 +       start: "node dist/other.js",
  11 +       port: 8080,
  12 +     }),
  13 +     database: prismaPostgres({
  14 +       id: "appDb",
  15 +       migrate: 'npx prisma db migrate --to production --db "$DATABASE_URL"',
  16 +     }),
  17 +   }), // Port of the server.

project:    shop (name from package.json)
address:    @shop.appDb
variables:  DATABASE_URL, DATABASE_URL_POOLED on web
migrate:    npx prisma db migrate --to production --db "$DATABASE_URL" (found migrations/app/refs/production.json; runs on every deploy)

ℹ prisma deploy now takes the install, build and start commands from prisma.config.ts. Change them there.
→ Create the database and deploy web: prisma deploy
`);
    expect(await deployedService(dir)).toEqual(before);
  });

  it("edits the nearest file above a subfolder and prints its path", async () => {
    const dir = await app({ files: { "prisma.config.ts": SHOP_CONFIG } });
    const src = path.join(dir, "src");
    await mkdir(src);
    const result = await run(src, ["app-db", "--service", "web"]);
    expect(result.stderr).toContain(
      '✔ Added database "app-db" to ../prisma.config.ts.\n',
    );
    expect(result.stderr).toContain("Edited ../prisma.config.ts\n");
    expect(result.stdout).toBe("../prisma.config.ts\tedited\n");
    expect(await filesIn(src)).toEqual({});
  });

  it("installs Composer's packages with pnpm before it adds the import", async () => {
    const dir = await app({
      files: {
        "pnpm-lock.yaml": "",
        "prisma.config.ts": ORM_CONFIG,
      },
      installed: false,
    });
    await installPackages(dir, "pnpm");
    const { runner, requests } = packageManager("pnpm");
    const result = await run(dir, ["app-db", "--service", "web"], runner);
    expect(requests).toHaveLength(1);
    expect(result.stdout).toBe(
      "package.json\tedited\npnpm-lock.yaml\tedited\nprisma.config.ts\tedited\n",
    );
  });

  it("puts package.json back and leaves the config file when the install fails", async () => {
    const dir = await app({
      files: {
        "pnpm-lock.yaml": "",
        "prisma.config.ts": ORM_CONFIG,
      },
      installed: false,
    });
    await installPackages(dir, "pnpm");
    const { runner } = packageManager("pnpm", async () => ({
      exitCode: 1,
      stderr: "ERR_PNPM_FETCH_404",
    }));
    expect(
      await refusal(dir, ["app-db", "--service", "web"], runner),
    ).toContain(
      "package.json was put back as it was, and prisma.config.ts was not changed.",
    );
  });

  it.runIf(process.platform !== "win32")(
    "keeps the file's permissions and a link to it",
    async () => {
      const dir = await app({ files: { "shared.config.ts": SHOP_CONFIG } });
      await chmod(path.join(dir, "shared.config.ts"), 0o600);
      await symlink("shared.config.ts", path.join(dir, "prisma.config.ts"));
      const result = await run(dir, ["app-db", "--service", "web"]);
      expect(result.exitCode).toBe(0);
      expect(
        (await lstat(path.join(dir, "prisma.config.ts"))).isSymbolicLink(),
      ).toBe(true);
      expect(
        (await stat(path.join(dir, "shared.config.ts"))).mode % 0o1000,
      ).toBe(0o600);
    },
  );
});

describe("postgres create --service, when the file already has the database", () => {
  async function rerun(config: string, argv: readonly string[]) {
    const dir = await app({ files: { "prisma.config.ts": config } });
    const before = await filesIn(dir);
    const result = await run(dir, argv);
    expect(await filesIn(dir)).toEqual(before);
    return result;
  }

  it("succeeds and changes nothing", async () => {
    const result = await rerun(SHOP_WITH_DATABASE, [
      "app-db",
      "--service",
      "web",
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
    expect(
      result.stderr,
    ).toBe(`ℹ Database "app-db" is already in prisma.config.ts. No file was changed.

address:    @shop.appDb
variables:  DATABASE_URL, DATABASE_URL_POOLED on web
migrate:    npx prisma7 migrate deploy

→ Deploy: prisma deploy
`);
  });

  it("reports changed: false under --json", async () => {
    const result = await rerun(SHOP_WITH_DATABASE, [
      "app-db",
      "--service",
      "web",
      "--json",
    ]);
    expect(printedResult(result.stdout)).toEqual({
      target: "config",
      changed: false,
      service: { name: "web" },
      database: { name: "appDb", address: "shop.appDb" },
      variables: [{ key: "DATABASE_URL" }, { key: "DATABASE_URL_POOLED" }],
      migrate: "npx prisma7 migrate deploy",
      filesWritten: [],
    });
  });

  it("leaves a migrate command that code works out as it is", async () => {
    const result = await rerun(
      SHOP_WITH_DATABASE.replace(
        '"npx prisma7 migrate deploy"',
        '({ environment }) => environment === "production" ? "a" : "b"',
      ),
      ["app-db", "--service", "web"],
    );
    expect(result.stderr).toContain(
      "migrate:    set by code in prisma.config.ts\n",
    );
  });

  it("reports the variable the entry has when none is named", async () => {
    const result = await rerun(
      SHOP_WITH_DATABASE.replace(
        'database: prismaPostgres({ id: "appDb"',
        'orders: prismaPostgres({ id: "orders"',
      ),
      ["orders", "--service", "web"],
    );
    expect(result.stderr).toContain(
      "address:    @shop.orders\nvariables:  ORDERS_URL, ORDERS_URL_POOLED on web\n",
    );
  });
});

describe("postgres create --service refuses, and leaves the config file as it was", () => {
  async function refused(config: string, ...argv: readonly string[]) {
    const dir = await app({ files: { "prisma.config.ts": config } });
    return refusal(dir, argv);
  }

  it("a variable that another database fills", async () => {
    expect(
      await refused(SHOP_WITH_DATABASE, "orders", "--service", "web"),
    ).toBe(`✘ [VARIABLE.ALREADY_EXISTS] DATABASE_URL already belongs to another database.
  why: In prisma.config.ts, @shop.appDb fills DATABASE_URL. No file was changed.
→ Use another variable: prisma postgres create orders --service web --variable ORDERS_URL
`);
  });

  it("and gives the line and the keys under --json", async () => {
    const dir = await app({
      files: { "prisma.config.ts": SHOP_WITH_DATABASE },
    });
    const result = await run(dir, ["orders", "--service", "web", "--json"]);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.ALREADY_EXISTS",
        where: { path: "prisma.config.ts", line: 7 },
        meta: { keys: ["DATABASE_URL"] },
      },
    });
  });

  it("a variable whose entry name a bucket has", async () => {
    expect(
      await refused(
        SHOP_CONFIG.replace("service }", "service, bucket }").replace(
          "  }),\n});",
          "    uploads: bucket(),\n  }),\n});",
        ),
        "files",
        "--service",
        "web",
        "--variable",
        "UPLOADS_URL",
      ),
    ).toBe(`✘ [VARIABLE.ALREADY_EXISTS] UPLOADS_URL already belongs to another entry.
  why: The database would need the entry name uploads, which a bucket() has in prisma.config.ts. No file was changed.
→ Use another variable: prisma postgres create files --service web --variable FILES_URL
`);
  });

  it("the name of a database that has another variable", async () => {
    expect(
      await refused(
        SHOP_WITH_DATABASE,
        "app-db",
        "--service",
        "web",
        "--variable",
        "ORDERS_URL",
      ),
    ).toBe(`✘ [POSTGRES.NAME_TAKEN] The name "app-db" is already used in this app.
  why: In prisma.config.ts, @shop.appDb fills DATABASE_URL. No file was changed.
→ Use another name: prisma postgres create app-db-db --service web --variable ORDERS_URL
`);
  });

  it("a Service that the file does not have", async () => {
    expect(
      await refused(SHOP_CONFIG, "app-db", "--service", "api"),
    ).toBe(`✘ [SERVICE.SELECTION_INVALID] There is no Service "api" in prisma.config.ts.
  why: The file has: web. No file was changed.
→ Use web: prisma postgres create app-db --service web
`);
  });

  it("a Service other than web in a file with no deploy section", async () => {
    expect(
      await refused(ORM_CONFIG, "app-db", "--service", "api"),
    ).toBe(`✘ [SERVICE.SELECTION_INVALID] There is no Service "api" in prisma.config.ts.
  why: The file has no deploy section, so its folder deploys as one Service named "web". No file was changed.
→ Use web: prisma postgres create app-db --service web
`);
  });

  it("an id that Composer gives to something else", async () => {
    const error = await refused(SHOP_CONFIG, "web-url", "--service", "web");
    expect(error).toContain(
      "[CONFIG.EDIT_INVALID] With the database in it, prisma.config.ts does not load, so it was not written.",
    );
    expect(error).toContain('would both have the provision id "webUrl"');
  });

  it("an app written in code", async () => {
    expect(
      await refused(
        `import { config } from "@prisma/composer-prisma-cloud/control";
import { definePrismaConfig } from "prisma/config";

export default definePrismaConfig({
  deploy: config("shop", ({ provision }) => {
    void provision;
  }),
});
`,
        "app-db",
        "--service",
        "web",
      ),
    ).toBe(`✘ [CONFIG.EDIT_UNSUPPORTED] prisma.config.ts can't be edited by this command.
  why: The app is written in code: config("shop", ({ provision }) => ...). No file was changed.
       To add the database, import rawPostgres from "@prisma/composer-prisma-cloud", provision the database in that function and pass it to web:

         const db = provision(rawPostgres({ name: "appDb" }));
         provision(web, { id: "web", deps: { db } });

       In the Service, declare deps: { db: rawPostgres() }. The Service then reads the URL from load(), not from DATABASE_URL.
→ Add these lines to prisma.config.ts, then run prisma deploy.
`);
  });

  const inPlace = SHOP_CONFIG.slice(SHOP_CONFIG.indexOf("{\n    web"), -7);
  const LIST_ELSEWHERE = SHOP_CONFIG.replace(inPlace, "entries").replace(
    "export default",
    `const entries = ${inPlace};\n\nexport default`,
  );

  it("a list that is built elsewhere in the file", async () => {
    expect(
      await refused(LIST_ELSEWHERE, "app-db", "--service", "web"),
    ).toBe(`✘ [CONFIG.EDIT_UNSUPPORTED] prisma.config.ts can't be edited by this command.
  why: The entries of config("shop", entries) are not written in place. No file was changed.
       To add the database, import prismaPostgres from "@prisma/composer-prisma-cloud/control" and add this entry:

         database: prismaPostgres({ id: "appDb" }),
→ Add the entry to prisma.config.ts, then run prisma deploy.
`);
  });

  it.each([
    [
      'The entries of config("shop", { ... }) are not written in place.',
      LIST_ELSEWHERE.replace(", entries)", ", { ...entries })"),
    ],
    [
      "The app is in a composer section, the older name of deploy.",
      SHOP_CONFIG.replace("deploy:", "composer:"),
    ],
    [
      "The deploy section is not a config(name, { ... }) call.",
      SHOP_CONFIG.replace(
        "deploy: config(",
        "deploy: Object.assign({}, config(",
      ).replace("  }),\n});", "  })),\n});"),
    ],
    [
      "The deploy section is not written in place.",
      SHOP_CONFIG.replace(
        "export default definePrismaConfig(",
        "const all = definePrismaConfig(",
      ).concat("export default all;\n"),
    ],
  ])("a file whose app is not a plain list: %s", async (problem, config) => {
    const error = await refused(config, "app-db", "--service", "web");
    expect(error).toContain("[CONFIG.EDIT_UNSUPPORTED]");
    expect(error).toContain(`why: ${problem} No file was changed.`);
  });

  it("a service section whose code would be lost, and prints the section to add", async () => {
    expect(
      await refused(
        `import { definePrismaConfig } from "prisma/config";

export default definePrismaConfig({
  service: { start: "node dist/other.js", port: Number("8080") },
});
`,
        "app-db",
        "--service",
        "web",
      ),
    ).toBe(`✘ [CONFIG.EDIT_UNSUPPORTED] prisma.config.ts can't be edited by this command.
  why: The service section has comments or code that moving its settings would lose. No file was changed.
       To add the database, import config, prismaPostgres and service from "@prisma/composer-prisma-cloud/control" and add this section:

         deploy: config("shop", {
           web: service({
             install: "npm ci",
             build: "npm run build",
             start: "node dist/other.js",
             port: 8080,
           }),
           database: prismaPostgres({ id: "appDb" }),
         }),

       Remove the service section. The lines above have its settings.
→ Add the section to prisma.config.ts, then run prisma deploy.
`);
  });

  it("a service section in another config file", async () => {
    const dir = await app({
      files: {
        "prisma.config.ts": ORM_CONFIG.replace(
          "definePrismaConfig({",
          'definePrismaConfig({\n  service: { start: "node a.js" },',
        ),
        "apps/web/package.json": JSON.stringify(SERVER_APP),
      },
    });
    const error = await refusal(
      dir,
      ["app-db", "--service", "web"],
      undefined,
      path.join(dir, "apps/web"),
    );
    expect(error).toContain(
      "[CONFIG.EDIT_UNSUPPORTED] ../../prisma.config.ts can't be edited by this command.",
    );
    expect(error).toContain(
      "→ Move the service section from ../../prisma.config.ts to prisma.config.ts, then run the command again.",
    );
  });

  it("a file that does not load", async () => {
    expect(
      await refused("export default {", "app-db", "--service", "web"),
    ).toContain("✘ [CLI.CONFIG_");
  });
});
