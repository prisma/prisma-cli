import { existsSync, mkdirSync, realpathSync } from "node:fs";
import {
  mkdir,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  type AnyCommand,
  type CommandContext,
  defineCommandFamily,
  positional,
} from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { createTestCli, mintTestJwt } from "@prisma/cli-engine/testing";
import { type AppRootNode, appRoot, Load } from "@prisma/composer";
import { defineConfig as composer } from "@prisma/composer/config";
import node from "@prisma/composer/node";
import { nodeBuild } from "@prisma/composer/node/control";
import {
  composerSection,
  createComposerFamily,
} from "@prisma/composer-cli/family";
import { createOperationsDouble } from "@prisma/composer-cli/testing";
import { compute } from "@prisma/composer-prisma-cloud";
import {
  type BuildOutput,
  type BuiltService,
  ServiceBuildError,
  type ServiceBuildSettings,
  type TraceSummary,
} from "@prisma/compute-sdk/service";
import Ajv2020 from "ajv/dist/2020";
import { Result } from "better-result";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cliGroups, platformCommandFamily } from "../src/cli";
import { createDeployCommand } from "../src/commands/deploy/command";
import { deployConfigSection } from "../src/commands/deploy/config";
import {
  inferServiceName,
  moduleFileText,
  SERVICE_ENTRY,
  serviceFileText,
  serviceTemplateOptions,
} from "../src/commands/deploy/service";
import { makeTempCwd, WORKSPACE } from "./service-testkit";

const sdk = vi.hoisted(() => ({ buildService: vi.fn() }));

vi.mock("@prisma/compute-sdk/service", async (original) => ({
  ...(await original<typeof import("@prisma/compute-sdk/service")>()),
  buildService: sdk.buildService,
}));

const build = nodeBuild();
const COMPOSER_SECTION = composer({
  extensions: [build],
  state: {
    extension: build.id,
    create: () => {
      throw new Error("no command in these tests reaches the state store");
    },
  },
});

const SETTINGS: ServiceBuildSettings = {
  packageManager: "npm",
  node: null,
  install: { value: "npm ci", from: "lockfile" },
  build: { value: "npm run build", from: "package.json" },
  start: {
    value: { kind: "command", command: "node server.js" },
    from: "package.json",
  },
  port: null,
  notes: [],
};

const DEPLOYED = {
  summary: {
    app: "web",
    findings: { unset: [] },
    nodes: [
      {
        address: "web.web",
        entities: [
          {
            kind: "compute-service",
            id: "cps_1",
            url: "https://web.prisma.build",
          },
        ],
      },
    ],
  },
  durationMs: 1200,
};

const ENTRYPOINT = ".prisma/launcher.mjs";
const ABOUT_BUILD_OUTPUT = /build output/i;

/** The folder `.prisma/output` of the Service folder, created as the build creates it. */
function outputFolder(dir: string): string {
  const folder = path.join(dir, ".prisma", "output");
  mkdirSync(folder, { recursive: true });

  return folder;
}

/** The build output of a traced server, in `.prisma/output` of the Service folder. */
function tracedServer(
  dir: string,
  trace: Partial<TraceSummary> = {},
): BuildOutput {
  return {
    dir: outputFolder(dir),
    entrypoint: ENTRYPOINT,
    kind: "traced server",
    trace: {
      files: 312,
      bytes: 4_230_000,
      entrypoints: ["server.js"],
      bins: [],
      optionalPeerDependencies: [],
      ...trace,
    },
  };
}

/** The standalone output of a Next.js build, in `.prisma/output` of the Service folder. */
function standaloneOutput(dir: string): BuildOutput {
  return {
    dir: outputFolder(dir),
    entrypoint: ENTRYPOINT,
    kind: "standalone output",
    framework: "Next.js",
  };
}

/** A build that succeeded. Without `output`, the build output is the standalone output of Next.js. */
function built(dir: string, output = standaloneOutput(dir)): BuiltService {
  return {
    settings: SETTINGS,
    start: {
      value: { kind: "command", command: "node server.js" },
      from: "package.json",
    },
    steps: [
      { name: "install", command: "npm ci", seconds: 4, ok: true },
      { name: "build", command: "npm run build", seconds: 3, ok: true },
    ],
    output,
  };
}

interface Harness {
  readonly cwd: string;
  /** The folder that holds the generated files and the copy of the build output. */
  readonly deployDir: string;
  readonly composerCalls: ReturnType<typeof createOperationsDouble>["calls"];
  readonly run: (
    argv: readonly string[],
    env?: Record<string, string>,
  ) => ReturnType<ReturnType<typeof createTestCli>["run"]>;
}

/**
 * The default package.json is a Next.js app with no start script. Its start
 * is the server file of the standalone output that only the CLI's build
 * stages, so the CLI builds it and deploys the generated Composer files.
 */
async function harness(
  options: {
    config?: Record<string, unknown>;
    packageJson?: Record<string, unknown>;
    composerDeploy?: (command: AnyCommand) => AnyCommand;
  } = {},
): Promise<Harness> {
  const cwd = await makeTempCwd("deploy-");
  await writeFile(
    path.join(cwd, "package.json"),
    JSON.stringify(
      options.packageJson ?? {
        name: "@acme/web",
        dependencies: { next: "^16.0.0" },
        scripts: { build: "next build" },
      },
    ),
  );
  if (options.packageJson !== undefined) {
    await writeFile(path.join(cwd, "package-lock.json"), "{}");
  }
  sdk.buildService.mockResolvedValue(Result.ok(built(cwd)));

  const double = createOperationsDouble({ deploy: ok(DEPLOYED) });
  const composerDeploy = createComposerFamily({
    operations: double.operations,
  }).commands.deploy;
  const deploy = createDeployCommand(
    options.composerDeploy?.(composerDeploy) ?? composerDeploy,
  );
  const cli = createTestCli({
    commandFamilies: [
      platformCommandFamily,
      defineCommandFamily({
        configSection: deployConfigSection,
        commands: { deploy },
      }),
    ],
    commands: { deploy },
    groups: { deploy: cliGroups.deploy },
    config: options.config,
    sessions: [
      {
        workspaceId: WORKSPACE.id,
        workspaceName: WORKSPACE.name,
        credential: {
          token: mintTestJwt({ sub: "usr_1", workspace_id: WORKSPACE.id }),
          refreshToken: undefined,
          expiresAt: undefined,
        },
      },
    ],
    selectedWorkspaceId: WORKSPACE.id,
    now: () => new Date(0),
  });

  return {
    cwd,
    deployDir: path.join(cwd, ".prisma", "deploy"),
    composerCalls: double.calls,
    run: (argv, env = {}) =>
      cli.run(argv, {
        cwd,
        env: { PRISMA_CLI_STATE_DIR: path.join(cwd, ".state"), ...env },
      }),
  };
}

type Run = Awaited<ReturnType<Harness["run"]>>;

/** The envelope of a --json run: the terminal result frame. */
function envelopeOf(run: Run) {
  const frame = run.envelope;
  if (frame === undefined) {
    throw new Error("the run wrote no result frame");
  }
  return frame;
}

async function write(file: string, text = ""): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
}

beforeEach(() => {
  sdk.buildService.mockReset();
});

describe("deploy: exit codes", () => {
  it("declares Composer's exit codes, so a code Composer's deploy returns is not an internal error", () => {
    const composerDeploy = createComposerFamily().commands.deploy;
    const deploy = createDeployCommand(composerDeploy);
    if (
      deploy.kind !== "result-command" ||
      composerDeploy.kind !== "result-command"
    ) {
      throw new Error("expected result commands");
    }
    expect(deploy.exitCodes).toEqual(composerDeploy.exitCodes);
    expect(deploy.outputSchema).toBe(composerDeploy.outputSchema);

    const withReportCode = {
      ...composerDeploy,
      exitCodes: {
        4: "The deploy succeeded, but --report could not be written",
      },
    };
    const wrapped = createDeployCommand(withReportCode);
    expect(wrapped.kind === "result-command" && wrapped.exitCodes).toEqual({
      4: "The deploy succeeded, but --report could not be written",
    });
  });
});

describe("deploy: what Composer's deploy declares", () => {
  const SUBJECT = "shop.catalog";

  function asksBeforeDeleting(
    answered: (answer: unknown) => void = () => undefined,
  ) {
    return (composerDeploy: AnyCommand): AnyCommand => {
      if (composerDeploy.kind !== "result-command") {
        throw new Error("expected a result command");
      }
      const deploy = composerDeploy.handler as (
        args: unknown,
        ctx: CommandContext<unknown>,
      ) => Promise<unknown>;
      return {
        ...composerDeploy,
        statements: {
          delete: { arity: 1, brief: "Allow this deploy to delete <subject>" },
        },
        handler: async (args: unknown, ctx: CommandContext<unknown>) => {
          answered(
            await ctx.prompt.statement(`Delete the database ${SUBJECT}?`, {
              subject: SUBJECT,
              verbs: ["delete"],
              validate: () => undefined,
            }),
          );
          return deploy(args, ctx);
        },
      };
    };
  }

  const repositories = [
    [
      "a Composer app",
      { config: { [composerSection.name]: COMPOSER_SECTION } },
    ],
    ["one Service", {}],
  ] as const;

  it.each(
    repositories,
  )("answers Composer's question with --delete, for %s", async (_case, repository) => {
    const answered = vi.fn();
    const h = await harness({
      ...repository,
      composerDeploy: asksBeforeDeleting(answered),
    });

    const result = await h.run(["deploy", "--delete", SUBJECT, "--json"]);

    expect(envelopeOf(result)).toMatchObject({ ok: true, exitCode: 0 });
    expect(answered).toHaveBeenCalledExactlyOnceWith({
      verb: "delete",
      text: SUBJECT,
      values: [SUBJECT],
    });
    expect(h.composerCalls.deploy).toHaveLength(1);
  });

  it.each(
    repositories,
  )("stops with CLI.CONSENT_REQUIRED when nothing answers Composer's question, for %s", async (_case, repository) => {
    const h = await harness({
      ...repository,
      composerDeploy: asksBeforeDeleting(),
    });

    const result = await h.run(["deploy", "--json"]);

    expect(envelopeOf(result)).toMatchObject({
      ok: false,
      error: {
        code: "CLI.CONSENT_REQUIRED",
        meta: { unanswered: [{ subject: SUBJECT, verbs: ["delete"] }] },
      },
    });
    expect(h.composerCalls.deploy).toHaveLength(0);
  });

  it("shows --delete in the help", async () => {
    const h = await harness({ composerDeploy: asksBeforeDeleting() });

    const result = await h.run(["deploy", "--help"]);

    expect(result.stdout + result.stderr).toContain(
      "--delete <subject>...  Allow this deploy to delete <subject>",
    );
  });

  it("passes on every declaration except the help, the config section and the text of --name", () => {
    const composerDeploy = createComposerFamily().commands.deploy;
    if (composerDeploy.kind !== "result-command") {
      throw new Error("expected a result command");
    }
    const declared = {
      ...composerDeploy,
      args: {
        ...composerDeploy.args,
        positionals: {
          app: positional.string({ brief: "The app", placeholder: "app" }),
        },
      },
      installsPackages: true,
      maySpawn: true,
      promisedEvents: ["endpoint"] as const,
      declaredByALaterEngine: true,
    };

    const deploy = createDeployCommand(declared);

    expect(deploy).toEqual({
      ...declared,
      help: deploy.help,
      args: {
        ...declared.args,
        flags: { ...declared.args.flags, name: deploy.args.flags.name },
      },
      needs: { ...declared.needs, config: deployConfigSection },
      handler: deploy.handler,
    });
  });

  it("refuses a Composer deploy that needs packages in the user's folder, which one Service does not have", () => {
    const composerDeploy = createComposerFamily().commands.deploy;
    if (composerDeploy.kind !== "result-command") {
      throw new Error("expected a result command");
    }

    expect(() =>
      createDeployCommand({
        ...composerDeploy,
        needs: { ...composerDeploy.needs, dependencies: ["alchemy"] },
      }),
    ).toThrow("needs alchemy installed in the user's folder");
  });
});

describe("deploy: result schema", () => {
  const ajv = new Ajv2020({ strict: false });

  async function composerDeploySchema(): Promise<object> {
    const file = createRequire(import.meta.url).resolve(
      "@prisma/composer-cli/cli/deploy-output.schema.json",
    );
    return JSON.parse(await readFile(file, "utf8"));
  }

  async function expectResultFitsComposersSchema(run: Run): Promise<void> {
    const envelope = envelopeOf(run);
    if (!envelope.ok) {
      throw new Error(`the deploy failed: ${JSON.stringify(envelope.error)}`);
    }
    const validate = ajv.compile(await composerDeploySchema());
    expect(validate(envelope.result), ajv.errorsText(validate.errors)).toBe(
      true,
    );
  }

  it("prints a result that fits Composer's deploy schema, for a Composer app", async () => {
    const h = await harness({
      config: { [composerSection.name]: COMPOSER_SECTION },
    });

    await expectResultFitsComposersSchema(await h.run(["deploy", "--json"]));
    expect(h.composerCalls.deploy).toHaveLength(1);
  });

  it("prints a result that fits Composer's deploy schema, for one Service", async () => {
    const h = await harness();

    await expectResultFitsComposersSchema(await h.run(["deploy", "--json"]));
    expect(sdk.buildService).toHaveBeenCalledTimes(1);
  });
});

describe("deploy: which path runs", () => {
  it("runs Composer's deploy unchanged when a config file declares a composer section", async () => {
    const h = await harness({
      config: { [composerSection.name]: COMPOSER_SECTION },
    });

    const result = await h.run(["deploy", "--environment", "staging"]);

    expect(result.exitCode).toBe(0);
    expect(h.composerCalls.deploy).toHaveLength(1);
    expect(h.composerCalls.deploy[0]).toMatchObject({
      cwd: h.cwd,
      environment: "staging",
      entry: undefined,
      name: undefined,
      reportPath: undefined,
    });
    expect(h.composerCalls.deps.deploy[0]?.credentials?.workspaceId).toBe(
      WORKSPACE.id,
    );
    expect(sdk.buildService).not.toHaveBeenCalled();
    expect(existsSync(h.deployDir)).toBe(false);
  });

  it("reports an invalid composer section as Composer does, and deploys nothing", async () => {
    const h = await harness({
      config: { [composerSection.name]: { extensions: "no" } },
    });

    const result = await h.run(["deploy", "--json"]);

    expect(envelopeOf(result)).toMatchObject({
      ok: false,
      error: { code: "CLI.CONFIG_SECTION_INVALID" },
    });
    expect(h.composerCalls.deploy).toHaveLength(0);
    expect(sdk.buildService).not.toHaveBeenCalled();
  });

  it("builds the folder as one Service when no config file declares a composer section", async () => {
    const h = await harness();

    const result = await h.run(["deploy"]);

    expect(result.exitCode).toBe(0);
    expect(sdk.buildService).toHaveBeenCalledTimes(1);
    expect(sdk.buildService.mock.calls[0]?.[0]).toMatchObject({
      dir: h.cwd,
      config: {},
    });
    expect(h.composerCalls.deploy).toHaveLength(1);
  });

  it("builds the folder as one Service when --entry names no file, which the deploy action always passes", async () => {
    const h = await harness();

    const result = await h.run(["deploy", "--entry", "module.ts"]);

    expect(result.exitCode).toBe(0);
    expect(sdk.buildService).toHaveBeenCalledTimes(1);
  });

  it("fails with the missing composer section error when --entry names a file that exists", async () => {
    const h = await harness();
    await write(path.join(h.cwd, "module.ts"), "export default {};\n");

    const result = await h.run(["deploy", "--entry", "module.ts", "--json"]);

    expect(envelopeOf(result)).toMatchObject({
      ok: false,
      error: {
        code: "CLI.CONFIG_SECTION_INVALID",
        summary: expect.stringContaining(
          `The '${composerSection.name}' section is missing`,
        ),
      },
      diagnostics: [{ code: "CONFIG.SECTION_MISSING" }],
    });
    expect(sdk.buildService).not.toHaveBeenCalled();
    expect(h.composerCalls.deploy).toHaveLength(0);
  });

  it("fails with the missing composer section error when a prisma-composer.config file exists", async () => {
    const h = await harness();
    await write(path.join(h.cwd, "prisma-composer.config.ts"));

    const result = await h.run(["deploy", "--json"]);

    expect(envelopeOf(result)).toMatchObject({
      ok: false,
      error: { code: "CLI.CONFIG_SECTION_INVALID" },
      diagnostics: [{ code: "CONFIG.SECTION_MISSING" }],
    });
    expect(sdk.buildService).not.toHaveBeenCalled();
  });
});

/** A server with dependencies, a build script and a start script. */
const SERVER_PACKAGE_JSON = {
  name: "@acme/web",
  dependencies: { hono: "^4.0.0" },
  scripts: { build: "tsc", start: "node dist/server.js" },
};

/** The app of the `deploy` section that Composer's deploy received. */
function deployedApp(h: Harness, call = 0): AppRootNode {
  const config = h.composerCalls.deploy[call]?.config;
  if (config === undefined) {
    throw new Error(`Composer's deploy was not called ${call + 1} times`);
  }
  const app = (config.value as { app?: AppRootNode }).app;
  if (app === undefined) {
    throw new Error("Composer's deploy received no app");
  }
  return app;
}

/** Each node of an app by its address, with the build of a service. */
function nodesOf(app: AppRootNode) {
  return Load(app).nodes.map(({ id, node: n }) => ({
    address: id,
    kind: n.kind,
    ...(n.kind === "service" ? { build: n.build } : {}),
  }));
}

describe("deploy: the deploy section a Service is deployed as", () => {
  it.each<[string, Parameters<typeof serviceTemplateOptions>, unknown]>([
    [
      "a start command",
      [
        {
          install: { value: "npm ci", from: "lockfile" },
          build: { value: "npm run build", from: "package.json" },
          port: null,
        },
        { kind: "command", command: "npm run start" },
      ],
      { install: "npm ci", build: "npm run build", start: "npm run start" },
    ],
    [
      "the start of a Next.js app, its next start script",
      [
        {
          install: {
            value: "pnpm install --frozen-lockfile",
            from: "lockfile",
          },
          build: { value: "pnpm run build", from: "package.json" },
          port: null,
        },
        { kind: "command", command: "pnpm run start" },
      ],
      {
        install: "pnpm install --frozen-lockfile",
        build: "pnpm run build",
        start: "pnpm run start",
      },
    ],
    [
      "the start of a Nuxt app, which its build output decides",
      [
        {
          install: { value: "npm ci", from: "lockfile" },
          build: { value: "npm run build", from: "package.json" },
          port: null,
        },
        { kind: "command", command: "bun .output/server/index.mjs" },
      ],
      {
        install: "npm ci",
        build: "npm run build",
        start: "bun .output/server/index.mjs",
      },
    ],
    [
      "a stated port",
      [
        {
          install: { value: "npm ci", from: "lockfile" },
          build: { value: "npm run build", from: "package.json" },
          port: { value: 4000, from: "config" },
        },
        { kind: "command", command: "npm run start" },
      ],
      {
        install: "npm ci",
        build: "npm run build",
        start: "npm run start",
        port: 4000,
      },
    ],
    [
      "a static site to static in place of start",
      [
        {
          install: { value: "npm ci", from: "lockfile" },
          build: { value: "npm run build", from: "package.json" },
          port: null,
        },
        { kind: "static", dir: "dist" },
      ],
      { install: "npm ci", build: "npm run build", static: "dist" },
    ],
    [
      "a Service with no build step to build: null",
      [
        {
          install: { value: "npm ci", from: "lockfile" },
          build: { value: null, from: "default" },
          port: null,
        },
        { kind: "command", command: "npm run start" },
      ],
      { install: "npm ci", build: null, start: "npm run start" },
    ],
    [
      "a Service with no dependencies to install: null",
      [
        {
          install: { value: null, from: "default" },
          build: { value: "npm run build", from: "package.json" },
          port: null,
        },
        { kind: "command", command: "npm run start" },
      ],
      { install: null, build: "npm run build", start: "npm run start" },
    ],
  ])("maps %s to service()", (_case, input, expected) => {
    expect(serviceTemplateOptions(...input)).toEqual(expected);
  });

  it("keeps the address that earlier releases gave the Service: <name>.web", async () => {
    const h = await harness({ packageJson: SERVER_PACKAGE_JSON });
    // What the module.ts and service.ts that earlier releases generated provisioned.
    const earlier = appRoot("web", ({ provision }) => {
      provision(
        compute({
          name: "web",
          deps: {},
          build: node({
            module: import.meta.url,
            dir: "./artifact",
            entry: ENTRYPOINT,
          }),
        }),
      );
    });

    await h.run(["deploy"]);

    const service = nodesOf(deployedApp(h)).filter((n) => n.kind === "service");
    expect(service.map((n) => n.address)).toEqual(["web.web"]);
    expect(service.map((n) => n.address)).toEqual(
      nodesOf(earlier)
        .filter((n) => n.kind === "service")
        .map((n) => n.address),
    );
    expect(SERVICE_ENTRY).toBe("web");
  });

  it("deploys a server as config(name, { web: service({ install, build, start }) }), without building it here", async () => {
    const h = await harness({ packageJson: SERVER_PACKAGE_JSON });

    const result = await h.run(["deploy", "--environment", "pr-12"]);

    expect(result.exitCode).toBe(0);
    expect(sdk.buildService).not.toHaveBeenCalled();
    expect(h.composerCalls.deploy[0]).toMatchObject({
      cwd: h.deployDir,
      environment: "pr-12",
      config: { file: path.join(h.deployDir, "prisma.config.ts") },
    });
    expect(nodesOf(deployedApp(h))).toEqual([
      {
        address: "web.web",
        kind: "service",
        build: {
          extension: "@prisma/composer-prisma-cloud",
          type: "commands",
          dir: "../..",
          install: "npm ci",
          build: "npm run build",
          start: "npm run start",
        },
      },
      { address: "web.webUrl", kind: "resource" },
      { address: "web", kind: "module" },
    ]);
    expect(existsSync(path.join(h.deployDir, "prisma.config.ts"))).toBe(true);
  });

  it("prints the commands it worked out", async () => {
    const h = await harness({ packageJson: SERVER_PACKAGE_JSON });

    const result = await h.run(["deploy"]);

    expect(result.stderr.split("\n")).toEqual(
      expect.arrayContaining([
        "Install command: npm ci (from lockfile)",
        "Build command: npm run build (from package.json)",
        "Start command: npm run start (from package.json)",
      ]),
    );
  });

  it("deploys a Next.js app with its next start script as the start, without building it here", async () => {
    const h = await harness({
      packageJson: {
        name: "shop",
        dependencies: { next: "^16.0.0", react: "^19.0.0" },
        scripts: { build: "next build", start: "next start" },
      },
    });

    await h.run(["deploy"]);

    expect(sdk.buildService).not.toHaveBeenCalled();
    expect(nodesOf(deployedApp(h))[0]).toMatchObject({
      address: "shop.web",
      build: { build: "npm run build", start: "npm run start" },
    });
  });

  it("builds a Service here first when only its build output decides the start, then states that start", async () => {
    const h = await harness({
      packageJson: {
        name: "blog",
        dependencies: { nuxt: "^4.0.0" },
        scripts: { build: "nuxt build" },
      },
    });
    const output = tracedServer(h.cwd);
    sdk.buildService.mockResolvedValue(
      Result.ok({
        ...built(h.cwd, output),
        start: {
          value: { kind: "command", command: "bun .output/server/index.mjs" },
          from: "build output",
        },
      }),
    );

    const result = await h.run(["deploy"]);

    expect(result.exitCode).toBe(0);
    expect(sdk.buildService).toHaveBeenCalledTimes(1);
    expect(nodesOf(deployedApp(h))[0]).toMatchObject({
      address: "blog.web",
      build: { start: "bun .output/server/index.mjs" },
    });
    expect(result.stderr.split("\n")).toEqual(
      expect.arrayContaining([
        "Start command: bun .output/server/index.mjs (from build output)",
        expect.stringContaining("The deploy builds it again."),
      ]),
    );
    // The build output of this build is not uploaded, so it does not stay in the Service folder.
    expect(existsSync(output.dir)).toBe(false);
  });

  it("shows the build's note when it builds a Service here and the build output is the whole Service folder", async () => {
    const h = await harness({
      packageJson: {
        name: "blog",
        dependencies: { nuxt: "^4.0.0" },
        scripts: { build: "nuxt build" },
      },
    });
    const note =
      "The build output is the whole Service folder: the start command runs no file and no bin that can be followed.";
    sdk.buildService.mockResolvedValue(
      Result.ok({
        ...built(h.cwd, {
          dir: h.cwd,
          entrypoint: ENTRYPOINT,
          kind: "whole folder",
          reason:
            "the start command runs no file and no bin that can be followed",
        }),
        settings: { ...SETTINGS, notes: [note] },
        start: {
          value: { kind: "command", command: "bun .output/server/index.mjs" },
          from: "build output",
        },
      }),
    );

    const result = await h.run(["deploy"]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(note);
  });

  it("gives the Service the port from the Service config", async () => {
    const h = await harness({
      packageJson: SERVER_PACKAGE_JSON,
      config: { service: { port: 4000 } },
    });

    await h.run(["deploy"]);

    expect(nodesOf(deployedApp(h))[0]).toMatchObject({
      build: { port: 4000 },
    });
    expect(Load(deployedApp(h)).params).toEqual([
      { serviceAddress: "web.web", slot: "port", binding: 4000 },
    ]);
  });

  it("deploys under --name", async () => {
    const h = await harness({ packageJson: SERVER_PACKAGE_JSON });

    await h.run(["deploy", "--name", "api"]);

    expect(nodesOf(deployedApp(h))[0]?.address).toBe("api.web");
  });

  it("removes the Composer files and the copy of the build output that earlier releases wrote", async () => {
    const h = await harness({ packageJson: SERVER_PACKAGE_JSON });
    await write(path.join(h.deployDir, "module.ts"), "earlier");
    await write(path.join(h.deployDir, "artifact", "server.js"), "earlier");

    await h.run(["deploy"]);

    expect(existsSync(path.join(h.deployDir, "module.ts"))).toBe(false);
    expect(existsSync(path.join(h.deployDir, "artifact"))).toBe(false);
  });

  it.each<
    [
      string,
      {
        config?: Record<string, unknown>;
        packageJson?: Record<string, unknown>;
      },
      Record<string, unknown>,
      string,
    ]
  >([
    [
      "a static site that the Service config names",
      {
        packageJson: SERVER_PACKAGE_JSON,
        config: { service: { static: "dist" } },
      },
      { install: "npm ci", build: "npm run build", static: "dist" },
      "Static files: dist (from config)",
    ],
    [
      "a Service with no build script",
      {
        packageJson: {
          name: "@acme/web",
          dependencies: { hono: "^4.0.0" },
          scripts: { start: "node server.js" },
        },
      },
      { install: "npm ci", build: null, start: "npm run start" },
      "Build command: none (package.json has no build script)",
    ],
    [
      "a Service with build: null in the Service config",
      {
        packageJson: SERVER_PACKAGE_JSON,
        config: { service: { build: null } },
      },
      { install: "npm ci", build: null, start: "npm run start" },
      "Build command: none (from config)",
    ],
    [
      "a Service with no dependencies",
      {
        packageJson: {
          name: "@acme/web",
          scripts: { build: "node build.js", start: "node server.js" },
        },
      },
      { install: null, build: "npm run build", start: "npm run start" },
      "Install command: none (package.json lists no dependencies)",
    ],
  ])("deploys %s as config() with service(), without building it here", async (_case, options, commands, line) => {
    const h = await harness(options);

    const result = await h.run(["deploy"]);

    expect(result.exitCode).toBe(0);
    expect(sdk.buildService).not.toHaveBeenCalled();
    const build = nodesOf(deployedApp(h))[0]?.build;
    expect(build).toMatchObject({ type: "commands", ...commands });
    expect(build).not.toHaveProperty("static" in commands ? "start" : "static");
    expect(result.stderr.split("\n")).toContain(line);
  });

  it("builds a Service here first when its build writes a static site, then states that folder", async () => {
    const h = await harness({
      packageJson: {
        name: "site",
        devDependencies: { vite: "^7.0.0" },
        scripts: { build: "vite build", dev: "vite" },
      },
    });
    await write(path.join(h.cwd, "dist", "index.html"), "<h1>site</h1>");
    sdk.buildService.mockResolvedValue(
      Result.ok({
        ...built(h.cwd, {
          dir: path.join(h.cwd, "dist"),
          entrypoint: ENTRYPOINT,
          kind: "static site",
        }),
        start: { value: { kind: "static", dir: "dist" }, from: "build output" },
      }),
    );

    const result = await h.run(["deploy"]);

    expect(result.exitCode).toBe(0);
    expect(sdk.buildService).toHaveBeenCalledTimes(1);
    expect(nodesOf(deployedApp(h))[0]).toMatchObject({
      address: "site.web",
      build: { install: "npm ci", build: "npm run build", static: "dist" },
    });
    expect(result.stderr.split("\n")).toContain(
      "Static files: dist (from build output)",
    );
    // The static site is the build's own folder, not a copy, so it stays.
    expect(existsSync(path.join(h.cwd, "dist", "index.html"))).toBe(true);
  });

  it("builds a Next.js app with no start script here and deploys its standalone output in the generated Composer files", async () => {
    const h = await harness();

    await h.run(["deploy"]);

    expect(sdk.buildService).toHaveBeenCalledTimes(1);

    expect(h.composerCalls.deploy[0]).toMatchObject({
      cwd: h.deployDir,
      config: { value: { entry: "./module.ts" } },
    });
  });
});

describe("deploy: the Service config", () => {
  it("passes the service section to the build", async () => {
    const service = { install: "npm ci", build: "next build", port: 3000 };
    const h = await harness({ config: { service } });

    await h.run(["deploy"]);

    expect(sdk.buildService.mock.calls[0]?.[0]).toMatchObject({
      dir: h.cwd,
      config: service,
    });
  });

  it.each([
    [{ port: "3000" }, "port"],
    [{ port: 70000 }, "port"],
    [{ start: "" }, "start"],
    [{ strat: "node server.js" }, "strat"],
  ])("refuses the service section %j", async (service, field) => {
    const h = await harness({ config: { service } });

    const result = await h.run(["deploy", "--json"]);

    expect(envelopeOf(result)).toMatchObject({
      ok: false,
      error: {
        code: "CLI.CONFIG_FIELD_INVALID",
        meta: { section: "service", field },
      },
    });
    expect(sdk.buildService).not.toHaveBeenCalled();
    expect(h.composerCalls.deploy).toHaveLength(0);
  });
});

describe("deploy: a build that produces no build output", () => {
  it.each([
    [
      "install_failed",
      "DEPLOY.SERVICE_INSTALL_FAILED",
      { name: "install", command: "npm ci", seconds: 2, ok: false },
    ],
    [
      "build_failed",
      "DEPLOY.SERVICE_BUILD_FAILED",
      { name: "build", command: "npm run build", seconds: 5, ok: false },
    ],
  ] as const)("stops with its own code when the build ends with %s, and shows the end of the output", async (code, cliCode, step) => {
    const h = await harness();
    const commandOutput = "Service step failed (exit code 2):\nerror TS2304";
    sdk.buildService.mockImplementation(
      async (options: { log: (text: string) => void }) => {
        options.log(`\n$ ${step.command}\n`);
        options.log("error TS2304\n");
        return Result.err(
          new ServiceBuildError({
            code,
            message: `Step failed: ${step.command}`,
            settings: SETTINGS,
            steps: [step],
            commandOutput,
          }),
        );
      },
    );

    const result = await h.run(["deploy", "--json"]);

    expect(result.exitCode).not.toBe(0);
    expect(envelopeOf(result)).toMatchObject({
      ok: false,
      error: {
        code: cliCode,
        summary: `Step failed: ${step.command}`,
        meta: {
          command: step.command,
          seconds: step.seconds,
          output: commandOutput,
        },
      },
    });
    expect(result.events).toContainEqual(
      expect.objectContaining({
        kind: "output",
        source: "build",
        line: "error TS2304",
      }),
    );
    expect(result.events).toContainEqual(
      expect.objectContaining({
        kind: "step-finished",
        id: "deploy.build",
        outcome: "failed",
        data: { steps: [step] },
      }),
    );
    expect(h.composerCalls.deploy).toHaveLength(0);
    expect(existsSync(h.deployDir)).toBe(false);
  });

  it("stops with DEPLOY.SERVICE_NO_START when no start rule matched, and shows the notes", async () => {
    const h = await harness();
    const note =
      "The start script runs a development server (vite). It is not used.";
    sdk.buildService.mockResolvedValue(
      Result.err(
        new ServiceBuildError({
          code: "no_start",
          message: "No start command.",
          settings: { ...SETTINGS, notes: [note] },
          steps: [],
        }),
      ),
    );

    const result = await h.run(["deploy", "--json"]);

    expect(envelopeOf(result)).toMatchObject({
      ok: false,
      error: { code: "DEPLOY.SERVICE_NO_START", summary: "No start command." },
    });
    expect(result.events).toContainEqual(
      expect.objectContaining({
        kind: "message",
        severity: "warn",
        text: note,
      }),
    );
    expect(h.composerCalls.deploy).toHaveLength(0);
    expect(existsSync(h.deployDir)).toBe(false);
  });
});

describe("deploy: a server that imports files from outside the Service folder", () => {
  it("stops with DEPLOY.SERVICE_FILES_OUTSIDE_FOLDER and says that a workspace member cannot be deployed", async () => {
    const h = await harness();
    const message =
      "The server imports ../../node_modules/express/index.js, which is outside the Service folder.";
    sdk.buildService.mockResolvedValue(
      Result.err(
        new ServiceBuildError({
          code: "files_outside_service",
          message,
          settings: SETTINGS,
          steps: [],
        }),
      ),
    );

    const result = await h.run(["deploy", "--json"]);

    expect(envelopeOf(result)).toMatchObject({
      ok: false,
      error: {
        code: "DEPLOY.SERVICE_FILES_OUTSIDE_FOLDER",
        summary: message,
        nextActions: [
          expect.objectContaining({
            label: expect.stringContaining("workspace"),
          }),
        ],
      },
    });
    expect(h.composerCalls.deploy).toHaveLength(0);
  });
});

describe("deploy: what the build output holds", () => {
  it("says that the build output is the standalone output of a framework, in one line", async () => {
    const h = await harness();

    const result = await h.run(["deploy"]);

    expect(result.exitCode).toBe(0);
    expect(h.composerCalls.deploy).toHaveLength(1);
    expect(
      result.stderr.split("\n").filter((line) => ABOUT_BUILD_OUTPUT.test(line)),
    ).toEqual(["Build output: the standalone output of Next.js"]);
  });

  it("gives the kind of the build output and its details with the finished build step", async () => {
    const h = await harness();
    const output = standaloneOutput(h.cwd);
    sdk.buildService.mockResolvedValue(Result.ok(built(h.cwd, output)));

    const result = await h.run(["deploy", "--json"]);

    expect(result.exitCode).toBe(0);
    expect(h.composerCalls.deploy).toHaveLength(1);
    expect(result.events).toContainEqual(
      expect.objectContaining({
        kind: "step-finished",
        id: "deploy.build",
        outcome: "ok",
        data: { steps: built(h.cwd).steps, output },
      }),
    );
  });
});

describe("deploy: the generated Composer files", () => {
  it("writes module.ts and service.ts into .prisma/deploy and hands that folder to Composer", async () => {
    const h = await harness();

    await h.run(["deploy"]);

    const moduleFile = path.join(h.deployDir, "module.ts");
    expect(await readFile(moduleFile, "utf8")).toBe(
      moduleFileText("web", undefined),
    );
    expect(await readFile(path.join(h.deployDir, "service.ts"), "utf8")).toBe(
      serviceFileText(ENTRYPOINT),
    );
    expect(h.composerCalls.deploy[0]).toMatchObject({
      cwd: h.deployDir,
      config: { file: moduleFile, value: { entry: "./module.ts" } },
    });
  });

  it("names the app, the service file and the copy of the build output in the files", () => {
    expect(moduleFileText("web", undefined)).toContain('appRoot("web",');
    expect(moduleFileText("web", undefined)).toContain("provision(web);");
    expect(serviceFileText(".prisma/launcher.mjs")).toContain(
      'dir: "./artifact",\n    entry: ".prisma/launcher.mjs",',
    );
  });

  it("gives the Composer service the port from the Service config", async () => {
    const h = await harness({ config: { service: { port: 4000 } } });

    await h.run(["deploy"]);

    expect(
      await readFile(path.join(h.deployDir, "module.ts"), "utf8"),
    ).toContain("provision(web, { params: { port: 4000 } });");
  });

  it("keeps the folder out of git and reads the files as ES modules", async () => {
    const h = await harness();

    await h.run(["deploy"]);

    expect(await readFile(path.join(h.deployDir, ".gitignore"), "utf8")).toBe(
      "*\n",
    );
    expect(
      JSON.parse(
        await readFile(path.join(h.deployDir, "package.json"), "utf8"),
      ),
    ).toEqual({ type: "module" });
  });

  it("links this CLI's own Composer packages next to the files", async () => {
    const h = await harness();

    await h.run(["deploy"]);

    for (const name of ["@prisma/composer", "@prisma/composer-prisma-cloud"]) {
      expect(realpathSync(path.join(h.deployDir, "node_modules", name))).toBe(
        realpathSync(
          path.dirname(
            fileURLToPath(import.meta.resolve(`${name}/package.json`)),
          ),
        ),
      );
    }
  });

  it("writes the same files at the same paths on a second deploy", async () => {
    const h = await harness();

    await h.run(["deploy"]);
    const first = await readFile(path.join(h.deployDir, "module.ts"), "utf8");
    await h.run(["deploy"]);

    expect(await readFile(path.join(h.deployDir, "module.ts"), "utf8")).toBe(
      first,
    );
    expect(h.composerCalls.deploy[1]?.cwd).toBe(h.composerCalls.deploy[0]?.cwd);
    expect(h.composerCalls.deploy[1]?.config.file).toBe(
      h.composerCalls.deploy[0]?.config.file,
    );
  });
});

describe("deploy: the clean copy of the build output", () => {
  it("copies only the standalone output, without .git and dotenv files at every depth", async () => {
    const h = await harness();
    const output = outputFolder(h.cwd);
    await write(path.join(output, ".git", "config"), "token");
    await write(path.join(output, ".env"), "SECRET=1");
    await write(path.join(output, ".env.production"), "SECRET=2");
    await write(path.join(output, "packages", "api", ".env"), "SECRET=3");
    await write(path.join(output, "packages", "api", ".git", "HEAD"));
    await write(path.join(output, "packages", "api", "index.js"), "api");
    await write(path.join(output, ".prisma", "launcher.mjs"), "launcher");
    await write(path.join(output, "server.js"), "server");
    await write(path.join(h.cwd, "node_modules", "next", "index.js"));
    await write(path.join(h.deployDir, "artifact", "earlier.js"), "earlier");

    await h.run(["deploy"]);

    const copy = path.join(h.deployDir, "artifact");
    expect((await readdir(copy, { recursive: true })).sort()).toEqual(
      [
        ".prisma",
        path.join(".prisma", "launcher.mjs"),
        "packages",
        path.join("packages", "api"),
        path.join("packages", "api", "index.js"),
        "server.js",
      ].sort(),
    );
    expect(await readFile(path.join(copy, "server.js"), "utf8")).toBe("server");
  });

  it.skipIf(process.platform === "win32")(
    "copies a link as the same link",
    async () => {
      const h = await harness();
      const output = outputFolder(h.cwd);
      await write(path.join(output, "node_modules", "tool", "cli.js"), "tool");
      await mkdir(path.join(output, "node_modules", ".bin"));
      await symlink(
        "../tool/cli.js",
        path.join(output, "node_modules", ".bin", "tool"),
      );

      await h.run(["deploy"]);

      expect(
        await readlink(
          path.join(h.deployDir, "artifact", "node_modules", ".bin", "tool"),
        ),
      ).toBe("../tool/cli.js");
    },
  );

  it("drops a file that the build output no longer has", async () => {
    const h = await harness();
    await write(path.join(outputFolder(h.cwd), "old.js"), "old");
    await h.run(["deploy"]);
    await rm(path.join(outputFolder(h.cwd), "old.js"));

    await h.run(["deploy"]);

    expect(existsSync(path.join(h.deployDir, "artifact", "old.js"))).toBe(
      false,
    );
  });
});

describe("deploy: the name", () => {
  it("uses --name when it is given", async () => {
    const h = await harness();

    await h.run(["deploy", "--name", "api"]);

    expect(
      await readFile(path.join(h.deployDir, "module.ts"), "utf8"),
    ).toContain('appRoot("api",');
    expect(h.composerCalls.deploy[0]?.name).toBe("api");
  });

  it.each([
    ["@acme/web", "web"],
    ["my.app", "my-app"],
    ["_private", "private"],
    ["My App!", "My-App"],
    ["shop_api-2", "shop_api-2"],
  ])("makes the package.json name %j valid for Composer: %j", async (name, expected) => {
    const cwd = await makeTempCwd("deploy-name-");
    await writeFile(path.join(cwd, "package.json"), JSON.stringify({ name }));

    expect(inferServiceName(cwd)).toBe(expected);
  });

  it.each([
    ["has no name", "{}"],
    [
      "has a name with no letter or digit",
      JSON.stringify({ name: "@acme/..." }),
    ],
    ["is not JSON", "{"],
  ])("uses the folder name when package.json %s", async (_case, manifest) => {
    const cwd = path.join(await makeTempCwd("deploy-name-"), "my site");
    await write(path.join(cwd, "package.json"), manifest);

    expect(inferServiceName(cwd)).toBe("my-site");
  });

  it("uses the folder name when there is no package.json", async () => {
    const cwd = path.join(await makeTempCwd("deploy-name-"), "docs");
    await mkdir(cwd);

    expect(inferServiceName(cwd)).toBe("docs");
  });
});

describe("deploy: what Composer's deploy receives and prints", () => {
  it("passes the environment through", async () => {
    const h = await harness();

    await h.run(["deploy", "--environment", "pr-12"]);

    expect(h.composerCalls.deploy[0]?.environment).toBe("pr-12");
  });

  it("resolves --report against the Service folder, not the deploy folder", async () => {
    const h = await harness();

    await h.run(["deploy", "--report", "out/report.json"]);

    expect(h.composerCalls.deploy[0]?.reportPath).toBe(
      path.join(h.cwd, "out", "report.json"),
    );
  });

  it("resolves PRISMA_COMPOSER_REPORT_FILE against the Service folder", async () => {
    const h = await harness();

    await h.run(["deploy"], { PRISMA_COMPOSER_REPORT_FILE: "report.json" });

    expect(h.composerCalls.deploy[0]?.reportPath).toBe(
      path.join(h.cwd, "report.json"),
    );
  });

  it("prints the result as a Composer deploy does", async () => {
    const service = await harness();
    const composerApp = await harness({
      config: { [composerSection.name]: COMPOSER_SECTION },
    });

    const fromService = await service.run(["deploy"]);
    const fromComposer = await composerApp.run(["deploy"]);

    expect(fromService.stdout).toBe(
      "web.web\tcompute-service\tcps_1\thttps://web.prisma.build\n",
    );
    expect(fromService.stdout).toBe(fromComposer.stdout);
  });
});
