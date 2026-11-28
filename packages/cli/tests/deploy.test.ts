import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  defineCommandFamily,
  type ManagementApiClient,
} from "@prisma/cli-engine";
import { createTestCli, mintTestJwt } from "@prisma/cli-engine/testing";
import { defineConfig as composer } from "@prisma/composer/config";
import { nodeBuild } from "@prisma/composer/node/control";
import { createComposerFamily } from "@prisma/composer-cli/family";
import { createOperationsDouble } from "@prisma/composer-cli/testing";
import type {
  BuildAppResult,
  BuildSettings,
  DeployAppOptions,
  DeployAppResult,
} from "@prisma/compute-sdk/app";
import { Result } from "better-result";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { cliGroups, platformCommandFamily } from "../src/cli";
import { createDeployCommand } from "../src/commands/deploy/command";
import { deployConfigSection } from "../src/commands/deploy/config";
import { getCliVersion } from "../src/lib/version";
import {
  fakeManagementClient,
  makeTempCwd,
  PROJECT,
  page,
  type Routes,
  readFlowRoutes,
  WORKSPACE,
} from "./service-testkit";

const sdk = vi.hoisted(() => ({
  buildApp: vi.fn(),
  deployApp: vi.fn(),
}));

vi.mock("@prisma/compute-sdk/app", async (original) => ({
  ...(await original<typeof import("@prisma/compute-sdk/app")>()),
  buildApp: sdk.buildApp,
  deployApp: sdk.deployApp,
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

const SETTINGS: BuildSettings = {
  packageManager: "npm",
  node: null,
  install: { value: "npm ci", from: "lockfile" },
  build: { value: "npm run build", from: "package.json" },
  start: { value: "node dist/index.js", from: "package.json" },
  static: null,
  port: null,
  notes: [],
};

const BUILT: BuildAppResult = {
  ok: true,
  settings: SETTINGS,
  steps: [
    { name: "install", command: "npm ci", seconds: 4, ok: true },
    { name: "build", command: "npm run build", seconds: 3, ok: true },
  ],
  artifact: { dir: "/app", entrypoint: ".prisma/launcher.mjs" },
};

const DEPLOYED: DeployAppResult = {
  ok: true,
  appId: "svc_new",
  deploymentId: "cpv_1",
  url: "https://web.prisma.build",
  port: 8080,
  start: { state: "listening", port: 8080 },
  promoted: true,
  attempts: [
    { deploymentId: "cpv_1", port: 8080, seconds: 28, start: "listening" },
  ],
};

const CREATED = {
  id: "svc_new",
  name: "web",
  region: { id: "eu-central-1" },
  branchId: "br_1",
  latestDeploymentId: null,
  appEndpointDomain: "web.prisma.build",
};

interface Harness {
  readonly cwd: string;
  readonly created: unknown[];
  readonly asked: unknown[];
  readonly headers: () => Record<string, string>;
  readonly composerCalls: ReturnType<typeof createOperationsDouble>["calls"];
  readonly run: (
    argv: readonly string[],
    options?: { tty?: boolean; env?: Record<string, string> },
  ) => ReturnType<ReturnType<typeof createTestCli>["run"]>;
}

async function harness(
  options: { config?: Record<string, unknown>; routes?: Routes } = {},
): Promise<Harness> {
  const cwd = await makeTempCwd("deploy-");
  await writeFile(
    path.join(cwd, "package.json"),
    JSON.stringify({ name: "@acme/web", scripts: { start: "node server.js" } }),
  );
  const created: unknown[] = [];
  const asked: unknown[] = [];
  const client = fakeManagementClient(
    readFlowRoutes({
      "GET /v1/apps": (init) => {
        asked.push(init.params?.query?.branchGitName);
        return { data: page([]) };
      },
      "POST /v1/apps": (init) => {
        created.push(init.body);
        return { data: { data: CREATED } };
      },
      ...options.routes,
    }),
  );
  type Middleware = { onRequest: (input: { request: Request }) => Request };
  const middlewares: Middleware[] = [];
  Object.assign(client, {
    use: (middleware: Middleware) => middlewares.push(middleware),
  });

  const double = createOperationsDouble();
  const deploy = createDeployCommand(
    createComposerFamily({ operations: double.operations }).commands.deploy,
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
    managementApi: { client: client as ManagementApiClient },
    now: () => new Date(0),
  });

  return {
    cwd,
    created,
    asked,
    composerCalls: double.calls,
    headers: () => {
      const request = new Request("https://api.prisma.io/v1/apps");
      for (const middleware of middlewares) {
        middleware.onRequest({ request });
      }
      return Object.fromEntries(request.headers.entries());
    },
    run: (argv, run = {}) =>
      cli.run(argv, {
        cwd,
        env: { PRISMA_CLI_STATE_DIR: path.join(cwd, ".state"), ...run.env },
        ...(run.tty ? { isTty: { stdout: true } } : {}),
      }),
  };
}

type Run = Awaited<ReturnType<Harness["run"]>>;

/** The envelope of a --json run: the terminal result frame. */
function envelopeOf(run: Run) {
  const frame = run.json.at(-1);
  if (frame?.kind !== "result") {
    throw new Error("the run wrote no result frame");
  }
  return frame.envelope;
}

function deployOptions(): DeployAppOptions {
  return sdk.deployApp.mock.calls[0]?.[0] as DeployAppOptions;
}

beforeEach(() => {
  sdk.buildApp.mockReset().mockResolvedValue(BUILT);
  sdk.deployApp.mockReset().mockResolvedValue(Result.ok(DEPLOYED));
});

describe("deploy: which path runs", () => {
  it("runs Composer's deploy when a config file declares a composer section", async () => {
    const h = await harness({ config: { composer: COMPOSER_SECTION } });

    const result = await h.run(["deploy", "--environment", "staging"]);

    expect(result.exitCode).toBe(0);
    expect(h.composerCalls.deploy).toHaveLength(1);
    expect(h.composerCalls.deploy[0]?.environment).toBe("staging");
    expect(h.composerCalls.deploy[0]?.cwd).toBe(h.cwd);
    expect(h.composerCalls.deps.deploy[0]?.credentials?.workspaceId).toBe(
      WORKSPACE.id,
    );
    expect(sdk.buildApp).not.toHaveBeenCalled();
  });

  it("refuses --project on a Composer deploy", async () => {
    const h = await harness({ config: { composer: COMPOSER_SECTION } });

    const result = await h.run(["deploy", "--project", PROJECT.id, "--json"]);

    expect(envelopeOf(result)).toMatchObject({
      ok: false,
      error: { code: "DEPLOY.APP_USAGE_ERROR" },
    });
    expect(h.composerCalls.deploy).toHaveLength(0);
  });

  it("reports an invalid composer section as Composer does, and deploys nothing", async () => {
    const h = await harness({ config: { composer: { extensions: "no" } } });

    const result = await h.run(["deploy", "--json"]);

    expect(result.exitCode).not.toBe(0);
    expect(envelopeOf(result)).toMatchObject({
      ok: false,
      error: { code: "CLI.CONFIG_SECTION_INVALID" },
    });
    expect(h.composerCalls.deploy).toHaveLength(0);
    expect(sdk.buildApp).not.toHaveBeenCalled();
  });

  it("runs a single-app deploy when no config file declares a composer section", async () => {
    const h = await harness();

    const result = await h.run(["deploy", "--project", PROJECT.id]);

    expect(result.exitCode).toBe(0);
    expect(h.composerCalls.deploy).toHaveLength(0);
    expect(sdk.buildApp).toHaveBeenCalledTimes(1);
  });

  it("ignores an --entry that names no file, which the deploy action always passes", async () => {
    const h = await harness();

    const result = await h.run([
      "deploy",
      "--entry",
      "module.ts",
      "--project",
      PROJECT.id,
    ]);

    expect(result.exitCode).toBe(0);
    expect(sdk.deployApp).toHaveBeenCalledTimes(1);
  });

  it("fails with Composer's missing-section error when --entry names a file that exists", async () => {
    const h = await harness();
    await writeFile(path.join(h.cwd, "module.ts"), "export default {};\n");

    const result = await h.run(["deploy", "--entry", "module.ts", "--json"]);

    expect(envelopeOf(result)).toMatchObject({
      ok: false,
      error: { code: "CONFIG.SECTION_MISSING" },
    });
    expect(sdk.buildApp).not.toHaveBeenCalled();
  });

  it("fails with Composer's missing-section error when a prisma-composer.config file exists", async () => {
    const h = await harness();
    await writeFile(path.join(h.cwd, "prisma-composer.config.ts"), "");

    const result = await h.run(["deploy", "--json"]);

    expect(envelopeOf(result)).toMatchObject({
      ok: false,
      error: { code: "CONFIG.SECTION_MISSING" },
    });
    expect(sdk.buildApp).not.toHaveBeenCalled();
  });
});

describe("deploy: the single-app target", () => {
  it("creates a service named after package.json, without the scope, on the default branch", async () => {
    const h = await harness();

    await h.run(["deploy", "--project", PROJECT.id]);

    expect(h.asked).toEqual(["main"]);
    expect(h.created).toEqual([
      { projectId: "proj_1", branchId: "br_1", displayName: "web" },
    ]);
    expect(deployOptions().target).toEqual({ appId: "svc_new" });
  });

  it("deploys to the service that already has the name, and creates none", async () => {
    const h = await harness({
      routes: {
        "GET /v1/apps": () => ({
          data: page([{ ...CREATED, id: "svc_old" }]),
        }),
      },
    });

    const result = await h.run(["deploy", "--project", PROJECT.id, "--json"]);

    expect(h.created).toEqual([]);
    expect(deployOptions().target).toEqual({ appId: "svc_old" });
    expect(envelopeOf(result)).toMatchObject({
      result: { service: { id: "svc_old", name: "web", existing: true } },
    });
  });

  it("names the service with --name", async () => {
    const h = await harness();

    await h.run(["deploy", "--project", PROJECT.id, "--name", "api"]);

    expect(h.created).toMatchObject([{ displayName: "api" }]);
  });

  it("names the service after the folder when package.json has no name", async () => {
    const h = await harness();
    await writeFile(path.join(h.cwd, "package.json"), "{}");

    await h.run(["deploy", "--project", PROJECT.id]);

    expect(h.created).toMatchObject([{ displayName: path.basename(h.cwd) }]);
  });

  it("deploys to the branch --environment names, and creates it when it is missing", async () => {
    const branches: unknown[] = [];
    const h = await harness({
      routes: {
        "GET /v1/projects/{projectId}/branches": (init) =>
          init.params?.query?.gitName === "pr-12"
            ? { data: page(branches) }
            : {
                data: page([
                  {
                    id: "br_1",
                    gitName: "main",
                    isDefault: true,
                    role: "production",
                  },
                ]),
              },
        "POST /v1/projects/{projectId}/branches": (init) => {
          const branch = {
            id: "br_pr",
            gitName: (init.body as { gitName: string }).gitName,
            isDefault: false,
            role: "preview",
          };
          branches.push(branch);
          return { data: { data: branch } };
        },
      },
    });

    const result = await h.run([
      "deploy",
      "--project",
      PROJECT.id,
      "--environment",
      "pr-12",
      "--json",
    ]);

    expect(h.created).toEqual([
      { projectId: "proj_1", branchId: "br_pr", displayName: "web" },
    ]);
    expect(envelopeOf(result)).toMatchObject({
      result: { branch: { name: "pr-12", production: false } },
    });
  });

  it("uses the project the directory is linked to", async () => {
    const h = await harness();
    await mkdir(path.join(h.cwd, ".prisma"));
    await writeFile(
      path.join(h.cwd, ".prisma", "local.json"),
      JSON.stringify({ workspaceId: WORKSPACE.id, projectId: PROJECT.id }),
    );

    const result = await h.run(["deploy", "--json"]);

    expect(envelopeOf(result)).toMatchObject({
      ok: true,
      result: { project: { id: "proj_1", name: "acme-app" } },
    });
  });

  it("fails before building when there is no linked project and no --project", async () => {
    const h = await harness();

    const result = await h.run(["deploy", "--json"]);

    expect(envelopeOf(result).ok).toBe(false);
    expect(sdk.buildApp).not.toHaveBeenCalled();
    expect(h.created).toEqual([]);
  });

  it("sends the deploy-source and client headers on Management API requests", async () => {
    const h = await harness();

    await h.run(["deploy", "--project", PROJECT.id]);
    expect(h.headers()).toMatchObject({
      "x-prisma-deploy-source": "cli",
      "x-prisma-client-name": "prisma-cli",
      "x-prisma-client-version": getCliVersion(),
    });
  });

  it("reports the source as github-action in GitHub Actions", async () => {
    const h = await harness();

    await h.run(["deploy", "--project", PROJECT.id], {
      env: { GITHUB_ACTIONS: "true" },
    });

    expect(h.headers()["x-prisma-deploy-source"]).toBe("github-action");
  });
});

describe("deploy: the App config", () => {
  it("passes the app section to the build, and the stated port to the deploy", async () => {
    const h = await harness({
      config: { app: { build: null, start: "bun server.ts", port: 3000 } },
    });
    sdk.buildApp.mockResolvedValue({
      ...BUILT,
      settings: { ...SETTINGS, port: { value: 3000, from: "config" } },
    });

    await h.run(["deploy", "--project", PROJECT.id]);

    expect(sdk.buildApp.mock.calls[0]?.[0]).toMatchObject({
      dir: h.cwd,
      config: { build: null, start: "bun server.ts", port: 3000 },
    });
    expect(deployOptions().port).toBe(3000);
  });

  it("passes no port when the App config states none", async () => {
    const h = await harness();

    await h.run(["deploy", "--project", PROJECT.id]);

    expect(deployOptions()).not.toHaveProperty("port");
    expect(deployOptions()).not.toHaveProperty("envVars");
  });

  it.each([
    [{ port: "3000" }, "port"],
    [{ port: 70000 }, "port"],
    [{ start: "" }, "start"],
    [{ strat: "node server.js" }, "strat"],
  ])("refuses the app section %j", async (app, field) => {
    const h = await harness({ config: { app } });

    const result = await h.run(["deploy", "--project", PROJECT.id, "--json"]);

    expect(envelopeOf(result)).toMatchObject({
      ok: false,
      error: {
        code: "CLI.CONFIG_FIELD_INVALID",
        meta: { section: "app", field },
      },
    });
    expect(sdk.buildApp).not.toHaveBeenCalled();
  });
});

describe("deploy: single-app output", () => {
  it("prints the target, the Build settings, each step and the URL", async () => {
    const h = await harness();
    await writeFile(path.join(h.cwd, "package-lock.json"), "{}");
    await writeFile(
      path.join(h.cwd, "package.json"),
      JSON.stringify({
        name: "web",
        scripts: { build: "tsc", start: "node dist/index.js" },
        dependencies: { koa: "3" },
      }),
    );
    sdk.deployApp.mockImplementation(async (options: DeployAppOptions) => {
      options.onEvent?.({
        type: "started",
        deploymentId: "cpv_1",
        port: 8080,
        seconds: 28,
      });
      options.onEvent?.({ type: "promoted", url: DEPLOYED.url });
      return Result.ok(DEPLOYED);
    });

    const result = await h.run(["deploy", "--project", PROJECT.id], {
      tty: true,
    });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe(
      [
        "",
        "  App      web",
        "  Project  acme-app",
        "  Branch   main (production)",
        "",
        "  Install  npm ci              from the lockfile",
        "  Build    npm run build       from package.json",
        "  Start    node dist/index.js  from package.json",
        "  Port     $PORT",
        "",
        "✔ Installed  4s",
        "✔ Built  3s",
        "✔ Uploaded  28s",
        "✔ Started  listening on port 8080",
        "✔ Promoted",
        "",
        "https://web.prisma.build",
        "",
        "→ Read the app's logs: prisma service logs svc_new",
        "",
      ].join("\n"),
    );
  });

  it("writes one data line to stdout: name, kind, service id and URL", async () => {
    const h = await harness();

    const result = await h.run(["deploy", "--project", PROJECT.id]);

    expect(result.stdout).toBe(
      "web\tcompute-service\tsvc_new\thttps://web.prisma.build\n",
    );
  });

  it("prints the note for a start script that runs a development server, and the start the build decided", async () => {
    const h = await harness();
    await writeFile(
      path.join(h.cwd, "package.json"),
      JSON.stringify({ name: "docs", scripts: { start: "docusaurus start" } }),
    );
    sdk.buildApp.mockResolvedValue({
      ...BUILT,
      steps: [],
      settings: {
        ...SETTINGS,
        start: null,
        static: { value: "build", from: "build output" },
      },
    });

    const result = await h.run(["deploy", "--project", PROJECT.id], {
      tty: true,
    });

    expect(result.stderr).toContain(
      "⚠ The start script runs a development server (docusaurus start). It is not used.",
    );
    expect(result.stderr).not.toContain("  Start ");
    expect(result.stderr).toContain("  Static   build  from build output\n");
  });

  it("says when the app listens on another port and the deploy runs again", async () => {
    const h = await harness();
    sdk.deployApp.mockImplementation(async (options: DeployAppOptions) => {
      options.onEvent?.({ type: "port-changed", from: 8080, to: 4123 });
      return Result.ok({
        ...DEPLOYED,
        port: 4123,
        start: { state: "listening", port: 4123 },
      });
    });

    const result = await h.run(["deploy", "--project", PROJECT.id], {
      tty: true,
    });

    expect(result.stderr).toContain(
      "⚠ App listens on port 4123, not 8080. Deploying again with port 4123.\n",
    );
    expect(result.stderr).toContain("✔ Started  listening on port 4123\n");
  });

  it("returns the result in --json mode", async () => {
    const h = await harness();

    const result = await h.run(["deploy", "--project", PROJECT.id, "--json"]);

    expect(envelopeOf(result)).toMatchObject({
      ok: true,
      commandId: "deploy",
      result: {
        app: "web",
        project: { id: "proj_1", name: "acme-app" },
        branch: { name: "main", production: true },
        service: { id: "svc_new", name: "web", existing: false },
        settings: SETTINGS,
        versionId: "cpv_1",
        url: "https://web.prisma.build",
        port: 8080,
        start: { state: "listening", port: 8080 },
        promoted: true,
      },
    });
  });
});

describe("deploy: single-app failures", () => {
  it("fails with no start command before anything is created or uploaded", async () => {
    const h = await harness();
    sdk.buildApp.mockResolvedValue({
      ok: false,
      settings: { ...SETTINGS, start: null },
      steps: BUILT.steps,
      failure: {
        code: "no_start",
        message:
          "No start command. Add a start script to package.json, or set start or static in prisma.config.ts.",
      },
    });

    const result = await h.run(["deploy", "--project", PROJECT.id], {
      tty: true,
    });

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(
      "✘ [DEPLOY.APP_NO_START] No start command. Add a start script to package.json, or set start or static in prisma.config.ts.\n",
    );
    expect(h.created).toEqual([]);
    expect(sdk.deployApp).not.toHaveBeenCalled();
  });

  it.each([
    ["install", "DEPLOY.APP_INSTALL_FAILED", "✘ Install failed  2s"],
    ["build", "DEPLOY.APP_BUILD_FAILED", "✘ Build failed  2s"],
  ] as const)("shows the failed %s step and the end of its output", async (name, code, line) => {
    const h = await harness();
    sdk.buildApp.mockImplementation(
      async (options: { log?: (text: string) => void }) => {
        options.log?.("\n$ the command\n");
        options.log?.("line one\nerror: it broke\n");
        return {
          ok: false,
          settings: SETTINGS,
          steps: [{ name, command: "the command", seconds: 2, ok: false }],
          failure: { code: `${name}_failed`, message: "failed" },
        };
      },
    );

    const result = await h.run(["deploy", "--project", PROJECT.id], {
      tty: true,
    });

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(`${line}\n`);
    expect(result.stderr).toContain("line one\nerror: it broke\n");
    expect(result.stderr).toContain(`✘ [${code}]`);
    expect(sdk.deployApp).not.toHaveBeenCalled();
  });

  it("fails without promoting when the app exits at start, and shows the app's output", async () => {
    const h = await harness();
    sdk.deployApp.mockResolvedValue(
      Result.ok({
        ...DEPLOYED,
        ok: false,
        promoted: false,
        url: "https://cpv-1.prisma.build",
        start: {
          state: "exited",
          code: 1,
          output: "Error: DATABASE_URL is not set",
        },
      }),
    );

    const human = await h.run(["deploy", "--project", PROJECT.id], {
      tty: true,
    });
    const json = await h.run(["deploy", "--project", PROJECT.id, "--json"]);

    expect(human.exitCode).not.toBe(0);
    expect(human.stderr).toContain("✘ Start failed  exited with code 1\n");
    expect(human.stderr).toContain("Error: DATABASE_URL is not set\n");
    expect(human.stderr).toContain(
      "✘ [DEPLOY.APP_EXITED] App exited with code 1. Not promoted.\n",
    );
    expect(human.stderr).not.toContain("Promoted\n");
    expect(envelopeOf(json)).toMatchObject({
      ok: false,
      error: {
        code: "DEPLOY.APP_EXITED",
        meta: {
          serviceId: "svc_new",
          versionId: "cpv_1",
          start: { state: "exited", code: 1 },
        },
      },
    });
  });

  it("fails without promoting when the app opens no port", async () => {
    const h = await harness();
    sdk.deployApp.mockResolvedValue(
      Result.ok({
        ...DEPLOYED,
        ok: false,
        promoted: false,
        start: { state: "silent", output: "" },
      }),
    );

    const result = await h.run(["deploy", "--project", PROJECT.id], {
      tty: true,
    });

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(
      "✘ [DEPLOY.APP_SILENT] App did not open a port within 60s. Not promoted.\n",
    );
  });

  it("fails when the app listens on another port than the stated one", async () => {
    const h = await harness({ config: { app: { port: 3000 } } });
    sdk.deployApp.mockResolvedValue(
      Result.ok({
        ...DEPLOYED,
        ok: false,
        promoted: false,
        port: 3000,
        start: { state: "listening", port: 4123 },
      }),
    );

    const result = await h.run(["deploy", "--project", PROJECT.id], {
      tty: true,
    });

    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain(
      "✘ [DEPLOY.APP_PORT_MISMATCH] App listens on port 4123, not 3000. Not promoted.\n",
    );
  });

  it("fails when the upload or an API call fails", async () => {
    const h = await harness();
    sdk.deployApp.mockResolvedValue(Result.err(new Error("upload refused")));

    const result = await h.run(["deploy", "--project", PROJECT.id, "--json"]);

    expect(result.exitCode).not.toBe(0);
    expect(envelopeOf(result)).toMatchObject({
      ok: false,
      error: { code: "SERVICE.DEPLOY_FAILED", why: "upload refused" },
    });
  });
});
