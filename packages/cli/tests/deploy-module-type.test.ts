/**
 * Deploys a Service with the real Composer packages, up to the first request
 * to the platform. Composer imports the generated files with Node's own
 * loader, which reads them by the `type` of the nearest package.json, so a
 * double of Composer's deploy cannot show that they load.
 */
import { execFile } from "node:child_process";
import { cp, mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { defineCommandFamily } from "@prisma/cli-engine";
import { createTestCli, mintTestJwt } from "@prisma/cli-engine/testing";
import { createComposerFamily } from "@prisma/composer-cli/family";
import type { BuiltService } from "@prisma/compute-sdk/service";
import { Result } from "better-result";
import { describe, expect, it, vi } from "vitest";

import { cliGroups, platformCommandFamily } from "../src/cli";
import { createDeployCommand } from "../src/commands/deploy/command";
import { deployConfigSection } from "../src/commands/deploy/config";
import {
  fakeManagementClient,
  makeTempCwd,
  WORKSPACE,
} from "./service-testkit";

const sdk = vi.hoisted(() => ({ buildService: vi.fn() }));

// Only the build of the Next.js app goes through this mock: Composer runs its own import of the SDK.
vi.mock("@prisma/compute-sdk/service", async (original) => ({
  ...(await original<typeof import("@prisma/compute-sdk/service")>()),
  buildService: sdk.buildService,
}));

const run = promisify(execFile);
const TIMEOUT = 60_000;
const COMMONJS_SERVER =
  'const { sep } = require("node:path"); console.log("CommonJS", typeof sep);\n';
const ES_MODULE_SERVER =
  'import { sep } from "node:path"; console.log("ES module", typeof sep);\n';

/** The code alone also stands for a deploy that got no client, and for a real request that failed. */
const FIRST_REQUEST_REFUSED = {
  code: "DEPLOY.CONTAINER_FAILED",
  summary: expect.stringContaining("service-testkit: unrouted request"),
};

/** Runs `prisma deploy` in `cwd`. The platform answers no request, so the deploy ends at the first one. */
async function deploy(cwd: string) {
  const command = createDeployCommand(createComposerFamily().commands.deploy);
  const client = fakeManagementClient({});
  const { envelope } = await createTestCli({
    commandFamilies: [
      platformCommandFamily,
      defineCommandFamily({
        configSection: deployConfigSection,
        commands: { deploy: command },
      }),
    ],
    commands: { deploy: command },
    groups: { deploy: cliGroups.deploy },
    managementApi: { client },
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
  }).run(["deploy", "--json"], {
    cwd,
    env: {
      PRISMA_CLI_STATE_DIR: await makeTempCwd("deploy-state-"),
      PRISMA_REGION: "eu-central-1",
    },
  });
  if (envelope === undefined || envelope.ok) {
    throw new Error("expected the deploy to end at the first request");
  }

  return envelope.error;
}

/** Runs the server as Compute gets it: the uploaded folder alone, with none of the folders it was staged in. */
async function runUploadedServer(cwd: string, name: string): Promise<string> {
  const uploaded = await makeTempCwd("deploy-uploaded-");
  await cp(
    path.join(
      cwd,
      ".prisma/deploy/.prisma-composer/artifacts",
      `${name}.web`,
      "bundle",
    ),
    uploaded,
    { recursive: true },
  );

  return (await run(process.execPath, [path.join(uploaded, "server.js")]))
    .stdout;
}

describe("deploy: the module type of the user's package.json", () => {
  it.each([
    ["commonjs", COMMONJS_SERVER, "CommonJS string\n"],
    [undefined, COMMONJS_SERVER, "CommonJS string\n"],
    ["module", ES_MODULE_SERVER, "ES module string\n"],
  ])(
    "loads the generated prisma.config.ts and uploads the server unchanged when type is %s",
    async (type, server, output) => {
      const cwd = await makeTempCwd("deploy-type-");
      await writeFile(
        path.join(cwd, "package.json"),
        JSON.stringify({
          name: "web",
          type,
          scripts: { start: "node server.js" },
        }),
      );
      await writeFile(path.join(cwd, "server.js"), server);

      const error = await deploy(cwd);

      expect(error).toMatchObject(FIRST_REQUEST_REFUSED);
      expect(await runUploadedServer(cwd, "web")).toBe(output);
      expect((await readdir(cwd)).sort()).toEqual([
        ".prisma",
        "package.json",
        "server.js",
      ]);
    },
    TIMEOUT,
  );

  it.each(["commonjs", undefined, "module"])(
    "loads the generated module.ts and service.ts of a Next.js app when type is %s",
    async (type) => {
      const cwd = await makeTempCwd("deploy-type-next-");
      const manifest = JSON.stringify({
        name: "shop",
        type,
        dependencies: { next: "^16.0.0" },
        scripts: { build: "next build" },
      });
      await writeFile(path.join(cwd, "package.json"), manifest);
      const output = path.join(cwd, ".prisma", "output");
      await mkdir(output, { recursive: true });
      await writeFile(path.join(output, "package.json"), manifest);
      await writeFile(
        path.join(output, "server.js"),
        type === "module" ? ES_MODULE_SERVER : COMMONJS_SERVER,
      );
      sdk.buildService.mockResolvedValue(
        Result.ok<BuiltService>({
          settings: {
            packageManager: "npm",
            node: null,
            install: { value: "npm ci", from: "lockfile" },
            build: { value: "npm run build", from: "package.json" },
            start: "after build",
            port: null,
            notes: [],
          },
          start: {
            value: { kind: "command", command: "node server.js" },
            from: "build output",
          },
          steps: [],
          output: {
            dir: output,
            entrypoint: "server.js",
            kind: "standalone output",
            framework: "Next.js",
          },
        }),
      );

      const error = await deploy(cwd);

      expect(error).toMatchObject(FIRST_REQUEST_REFUSED);
      expect(await runUploadedServer(cwd, "shop")).toBe(
        type === "module" ? "ES module string\n" : "CommonJS string\n",
      );
      expect((await readdir(cwd)).sort()).toEqual([".prisma", "package.json"]);
    },
    TIMEOUT,
  );
});
