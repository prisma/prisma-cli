import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Envelope, ManagementApiClient } from "@prisma/cli-engine";
import { createTestCli, mintTestJwt } from "@prisma/cli-engine/testing";
import { describe, expect, it } from "vitest";
import { buildListCommand } from "../src/commands/build/list";
import { buildLogsCommand } from "../src/commands/build/logs";
import { printedResult } from "./helpers/printed-result";

const SESSION = {
  workspaceId: "ws_1",
  workspaceName: "Acme Inc",
  credential: {
    token: mintTestJwt({ sub: "usr_1", workspace_id: "ws_1" }),
    refreshToken: undefined,
    expiresAt: undefined,
  },
};

const PROJECTS = [
  {
    id: "proj_1",
    name: "Billing",
    workspace: { id: "wksp_ws_1", name: "Acme Inc" },
  },
];

const FAILED_BUILD = {
  id: "bld_2",
  source: "ci",
  state: "failed",
  phase: "build",
  commitSha: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432",
  branchName: "feature-x",
  gitRepoId: "repo_1",
  projectId: "proj_1",
  branchId: "br_2",
  externalLogUrl: null,
  deployedUrl: null,
  applicationTopologyContentHash: null,
  errorMessage: "build failed: exit code 1",
  failingStep: "build",
  createdAt: "2026-12-03T09:11:42.000Z",
  startedAt: "2026-12-03T09:11:42.000Z",
  finishedAt: "2026-12-03T09:12:10.000Z",
};

const LOG = {
  buildId: "bld_2",
  job: {
    name: "deploy",
    url: "https://github.com/acme/billing/actions/runs/1/job/2",
    conclusion: "failure",
    steps: [{ name: "Deploy", conclusion: "failure" }],
  },
  lines: [
    "2026-12-03T09:11:58.3736739Z ##[group]build",
    "2026-12-03T09:11:59.8093597Z > build",
    "2026-12-03T09:12:01.0000000Z ##[error]build failed: exit code 1",
  ],
  truncated: false,
  errors: ["2026-12-03T09:12:01.0000000Z ##[error]build failed: exit code 1"],
};

interface Call {
  readonly path: string;
  readonly init: {
    params?: { path?: Record<string, string>; query?: Record<string, unknown> };
  };
}

function buildClient(
  routes: Readonly<Record<string, (call: Call) => unknown>> = {},
  calls: Call[] = [],
): ManagementApiClient {
  return {
    GET: async (apiPath: string, init: Call["init"]) => {
      const call: Call = { path: apiPath, init: init ?? {} };
      calls.push(call);
      const route = routes[apiPath];
      if (route) {
        return route(call);
      }
      if (apiPath === "/v1/projects") {
        return { data: { data: PROJECTS } };
      }
      if (apiPath === "/v1/builds") {
        return {
          data: {
            data: [FAILED_BUILD],
            pagination: { hasMore: false, nextCursor: null },
          },
        };
      }
      if (apiPath === "/v1/builds/{buildId}/logs") {
        return { data: { data: LOG } };
      }
      throw new Error(`unexpected GET ${apiPath}`);
    },
  } as unknown as ManagementApiClient;
}

function makeCli(client: ManagementApiClient) {
  return createTestCli({
    commands: {
      "build list": buildListCommand,
      "build logs": buildLogsCommand,
    },
    groups: { build: { brief: "Inspect builds" } },
    sessions: [SESSION],
    selectedWorkspaceId: SESSION.workspaceId,
    managementApi: { client },
    now: () => new Date(0),
  });
}

async function linkedCwd() {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "build-test-"));
  await mkdir(path.join(cwd, ".prisma"), { recursive: true });
  await writeFile(
    path.join(cwd, ".prisma", "local.json"),
    `${JSON.stringify({ workspaceId: "ws_1", projectId: "proj_1" })}\n`,
    "utf8",
  );
  return cwd;
}

function envelope(run: { readonly envelope: Envelope | undefined }): Envelope {
  if (run.envelope === undefined) {
    throw new Error("expected an envelope");
  }
  return run.envelope;
}

describe("prisma build list", () => {
  it("lists the linked project's builds, one tab-separated line each", async () => {
    const calls: Call[] = [];
    const result = await makeCli(buildClient({}, calls)).run(
      ["build", "list", "--state", "failed"],
      { cwd: await linkedCwd(), isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls.find((call) => call.path === "/v1/builds")?.init.params,
    ).toEqual({
      query: { projectId: "proj_1", limit: 20, state: "failed" },
    });
    expect(result.presented?.presentation.stdout).toEqual([
      "bld_2\tfailed\tfeature-x\t9f8e7d6c5b4a39281706f5e4d3c2b1a098765432\t2026-12-03T09:11:42.000Z\tci",
    ]);
  });
});

describe("build's --json results", () => {
  it("lists builds in the shape every list has", async () => {
    const result = await makeCli(buildClient()).run(
      ["build", "list", "--json"],
      {
        cwd: await linkedCwd(),
      },
    );

    expect(printedResult(result.stdout)).toEqual({
      context: { project: { id: "proj_1", name: "Billing" } },
      items: [
        {
          id: "bld_2",
          state: "failed",
          trigger: "ci",
          branch: { name: "feature-x" },
          commitSha: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432",
          createdAt: "2026-12-03T09:11:42.000Z",
          failingStep: "build",
          errorMessage: "build failed: exit code 1",
        },
      ],
      count: 1,
      hasMore: false,
    });
  });

  it("names the build as an object in a log", async () => {
    const result = await makeCli(buildClient()).run([
      "build",
      "logs",
      "bld_2",
      "--json",
    ]);

    const printed = printedResult(result.stdout);
    expect(printed).toMatchObject({
      build: { id: "bld_2" },
      job: { name: "deploy", conclusion: "failure" },
      truncated: false,
      errorLines: LOG.errors,
    });
    expect(printed).not.toHaveProperty("buildId");
    expect(printed).not.toHaveProperty("errors");
  });
});

describe("prisma build logs", () => {
  it("points an unknown build id at build list, not at the API's hint", async () => {
    const result = await makeCli(
      buildClient({
        "/v1/builds/{buildId}/logs": () => ({
          error: {
            error: {
              code: "notFound",
              message: "Build with id nope not found",
              hint: "Use GET /v1/{resource} to list available IDs.",
            },
          },
          response: new Response(null, { status: 404 }),
        }),
      }),
    ).run(["build", "logs", "bld_nope", "--json"]);

    expect(result.exitCode).toBe(2);
    expect(envelope(result)).toMatchObject({
      ok: false,
      error: {
        code: "BUILD.API_ERROR",
        why: "Build with id nope not found",
        meta: { status: 404, apiCode: "notFound" },
        nextActions: [
          {
            kind: "run-command",
            label: "List the project's builds",
            command: "prisma build list",
          },
        ],
      },
    });
  });

  it("prints every line of the build", async () => {
    const result = await makeCli(buildClient()).run(
      ["build", "logs", "bld_2"],
      { isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(result.presented?.presentation.stdout).toEqual(LOG.lines);
  });

  it("reads the linked project's newest build when no id is given", async () => {
    const calls: Call[] = [];
    const result = await makeCli(buildClient({}, calls)).run(
      ["build", "logs"],
      { cwd: await linkedCwd(), isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls.find((call) => call.path === "/v1/builds")?.init.params,
    ).toEqual({ query: { projectId: "proj_1", limit: 1 } });
    expect(calls.at(-1)?.init.params?.path).toEqual({ buildId: "bld_2" });
  });

  it("says so when the project has no builds", async () => {
    const result = await makeCli(
      buildClient({
        "/v1/builds": () => ({
          data: { data: [], pagination: { hasMore: false, nextCursor: null } },
        }),
      }),
    ).run(["build", "logs", "--json"], { cwd: await linkedCwd() });

    expect(envelope(result)).toMatchObject({
      ok: false,
      error: {
        code: "BUILD.NONE",
        summary: "Project Billing has no builds yet",
      },
    });
  });

  it("prints only the error lines with --errors", async () => {
    const result = await makeCli(buildClient()).run(
      ["build", "logs", "bld_2", "--errors"],
      { isTty: { stdout: true } },
    );

    expect(result.presented?.presentation.stdout).toEqual(LOG.errors);
  });

  it("asks the API for the last lines with --tail", async () => {
    const calls: Call[] = [];
    await makeCli(buildClient({}, calls)).run(
      ["build", "logs", "bld_2", "--tail", "50"],
      { isTty: { stdout: true } },
    );

    expect(calls.at(-1)?.init.params).toEqual({
      path: { buildId: "bld_2" },
      query: { tail: 50 },
    });
  });

  it("refuses a --tail the API would refuse, before calling it", async () => {
    const calls: Call[] = [];
    const result = await makeCli(buildClient({}, calls)).run([
      "build",
      "logs",
      "bld_2",
      "--tail",
      "5000",
      "--json",
    ]);

    expect(envelope(result)).toMatchObject({
      ok: false,
      error: { code: "BUILD.TAIL_INVALID" },
    });
    expect(calls).toEqual([]);
  });

  it("passes on the API's reason when GitHub limits requests", async () => {
    const result = await makeCli(
      buildClient({
        "/v1/builds/{buildId}/logs": () => ({
          error: {
            error: {
              code: "upstreamUnavailable",
              message:
                "GitHub is limiting requests from the Prisma GitHub App on acme/billing. Try again in 30 seconds.",
            },
          },
          response: new Response(null, { status: 503 }),
        }),
      }),
    ).run(["build", "logs", "bld_2", "--json"]);

    expect(envelope(result)).toMatchObject({
      ok: false,
      error: {
        code: "BUILD.API_ERROR",
        why: "GitHub is limiting requests from the Prisma GitHub App on acme/billing. Try again in 30 seconds.",
        meta: { status: 503 },
      },
    });
  });
});
