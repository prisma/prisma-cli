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

/** The recorded answer of the real API for a preview build that lacked two
 *  variables (2026-12-24). */
const PREFLIGHT_MESSAGE = [
  "Deploy failed. 2 platform variables a service needs have no value:",
  '  - EMAIL_DELIVERY_CREDENTIAL  (read by service "studio.mail.service", field "deliveryCredential")',
  '  - OWNER_PASSWORD  (read by service "studio.app", field "ownerPassword")',
  "",
  "Set them on the platform, then deploy again:",
  "  - prisma project variable add 'EMAIL_DELIVERY_CREDENTIAL=<value>' --project 'proj_mk9l9y09fkl4hhancrwxo66y' --group 'preview'",
  "  - prisma project variable add 'OWNER_PASSWORD=<value>' --project 'proj_mk9l9y09fkl4hhancrwxo66y' --group 'preview'",
].join("\n");

const VARIABLE_COMMANDS = PREFLIGHT_MESSAGE.split("\n")
  .filter((line) => line.includes("variable add"))
  .map((line) => line.replace("  - ", ""));

const PREVIEW_BUILD = {
  ...FAILED_BUILD,
  id: "bld_c5a80tlwz6j5fof18bbw6fit",
  source: "webhook",
  phase: "deploy",
  commitSha: "654d8d04e2d26656bb23f88b3464dbbd0e4752dd",
  branchName: "try-it",
  errorMessage: PREFLIGHT_MESSAGE,
  failingStep: "DEPLOY.PREFLIGHT_FAILED",
  createdAt: "2026-12-24T02:42:38.226Z",
};

const MAIN_BUILD = {
  ...PREVIEW_BUILD,
  branchName: "main",
  commitSha: "ef19d7c152fb49b6b2c412d1342b36c35f6020be",
};

const RECORDED_BUILDS = [
  PREVIEW_BUILD,
  {
    ...MAIN_BUILD,
    id: "bld_oojr626n4kquni2oks9mikm9",
    state: "running",
    errorMessage: null,
    failingStep: null,
    createdAt: "2026-12-24T02:42:36.819Z",
  },
  {
    ...MAIN_BUILD,
    id: "bld_p3c0hndjk352eltrxk5z6ji7",
    state: "succeeded",
    source: "cli",
    errorMessage: null,
    failingStep: null,
    createdAt: "2026-12-24T02:41:12.753Z",
  },
  {
    ...MAIN_BUILD,
    id: "bld_cwzwe3dwz2fegotahbbktgwv",
    source: "cli",
    errorMessage: PREFLIGHT_MESSAGE.replaceAll("'preview'", "'production'"),
    createdAt: "2026-12-24T02:41:04.123Z",
  },
];

const NO_LOG =
  "This build was not reported by a GitHub Actions run, so the platform has no log for it. A deploy run from the CLI prints its log where it ran.";

const PUSH_AGAIN = {
  kind: "user-choice",
  label:
    "To build again, push to branch try-it. If the fix leaves nothing to commit, push an empty commit.",
};

const VERBOSE = {
  kind: "user-choice",
  label:
    "Re-run with --log-level verbose for the underlying API response details.",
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

function listing(builds: readonly unknown[]) {
  return buildClient({
    "/v1/builds": () => ({
      data: {
        data: builds,
        pagination: { hasMore: false, nextCursor: null },
      },
    }),
  });
}

/** A client that refuses the build's log, and answers `build` for the build. */
function refusedLog(
  status: number,
  build: () => unknown,
  calls: Call[] = [],
): ManagementApiClient {
  return buildClient(
    {
      "/v1/builds/{buildId}/logs": () => ({
        error: { error: { code: "invalid", message: NO_LOG } },
        response: new Response(null, { status }),
      }),
      "/v1/builds/{buildId}": build,
    },
    calls,
  );
}

async function runList(
  builds: readonly unknown[],
  ...flags: readonly string[]
) {
  return makeCli(listing(builds)).run(["build", "list", ...flags], {
    cwd: await linkedCwd(),
  });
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

describe("why a build failed, in prisma build list", () => {
  it.each([
    ["human", [], "stderr"],
    ["markdown", ["--format", "markdown"], "stdout"],
  ] as const)("prints the newest failure's reason in %s output", async (_format, flags, stream) => {
    const result = await runList(RECORDED_BUILDS, ...flags);

    expect(result.exitCode).toBe(0);
    expect(result[stream]).toContain(
      "Build bld_c5a80tlwz6j5fof18bbw6fit of branch try-it failed at step DEPLOY.PREFLIGHT_FAILED:",
    );
    expect(result[stream]).toContain(PREFLIGHT_MESSAGE);
    for (const command of VARIABLE_COMMANDS) {
      expect(result[stream]).toContain(command);
    }
    expect(result[stream]).toContain(PUSH_AGAIN.label);
    expect(result[stream]).not.toContain("--group 'production'");
  });

  it("points to build logs for the newest other failed build", async () => {
    const result = await runList(
      [
        ...RECORDED_BUILDS,
        { ...PREVIEW_BUILD, id: "bld_dev", branchName: "dev" },
        { ...PREVIEW_BUILD, id: "bld_old", branchName: "old" },
      ],
      "--json",
    );

    expect(envelope(result).nextActions).toEqual([
      PUSH_AGAIN,
      {
        kind: "run-command",
        label: "See why build bld_dev of branch dev failed",
        command: "prisma build logs bld_dev",
      },
    ]);
  });

  it("points once to another failed GitHub Actions build, even with no recorded reason", async () => {
    const result = await runList(
      [PREVIEW_BUILD, { ...FAILED_BUILD, errorMessage: null }],
      "--json",
    );

    expect(envelope(result).nextActions).toEqual([
      PUSH_AGAIN,
      {
        kind: "run-command",
        label: "See why build bld_2 of branch feature-x failed",
        command: "prisma build logs bld_2",
      },
    ]);
  });

  it("leaves the reason out of the data lines", async () => {
    const result = await runList(RECORDED_BUILDS);

    expect(result.stdout.trimEnd().split("\n")).toHaveLength(
      RECORDED_BUILDS.length,
    );
  });

  it("neither explains nor points to a build that a newer one of its branch replaced", async () => {
    const result = await runList(RECORDED_BUILDS.slice(1));

    expect(result.stderr).not.toContain("Deploy failed.");
    expect(result.presented?.presentation.next).toEqual([]);
  });

  it("says that Prisma recorded no reason when there is none", async () => {
    const result = await runList([
      { ...PREVIEW_BUILD, errorMessage: null, failingStep: null },
    ]);

    expect(result.stderr).toContain(
      "Build bld_c5a80tlwz6j5fof18bbw6fit of branch try-it failed. Prisma recorded no reason.",
    );
  });

  it("does not promise a reason for another failed build that has none", async () => {
    const result = await runList(
      [
        PREVIEW_BUILD,
        { ...MAIN_BUILD, id: "bld_unexplained", errorMessage: null },
      ],
      "--json",
    );

    expect(envelope(result).nextActions).toEqual([PUSH_AGAIN]);
  });

  it.each([
    "setup",
    "manual",
  ])("says that a push builds again for a %s build", async (source) => {
    const result = await runList([{ ...PREVIEW_BUILD, source }], "--json");

    expect(envelope(result).nextActions).toEqual([PUSH_AGAIN]);
  });

  it.each([
    "cli",
    "template",
    "vercel",
  ])("does not say that a push builds again for a %s build", async (source) => {
    const result = await runList([{ ...PREVIEW_BUILD, source }], "--json");

    expect(envelope(result).nextActions).toEqual([]);
  });

  describe("for a failed GitHub Actions build below a newer one that succeeded", () => {
    const succeeded = {
      ...FAILED_BUILD,
      id: "bld_main",
      state: "succeeded",
      branchName: "main",
      errorMessage: null,
      failingStep: null,
    };
    const readItsLog = {
      kind: "run-command",
      label: "Read the log of build bld_2",
      command: "prisma build logs bld_2",
    };

    it("prints the reason and points to that build's log", async () => {
      const builds = [succeeded, FAILED_BUILD];

      expect((await runList(builds)).stderr).toContain(
        "Build bld_2 of branch feature-x failed at step build:\n\nbuild failed: exit code 1\n",
      );
      expect(envelope(await runList(builds, "--json")).nextActions).toEqual([
        readItsLog,
      ]);
    });

    it("says that the build has a log when no reason was recorded", async () => {
      const builds = [succeeded, { ...FAILED_BUILD, errorMessage: null }];

      expect((await runList(builds)).stderr).toContain(
        "Build bld_2 of branch feature-x failed at step build. Prisma recorded no reason. Its log may say why.",
      );
      expect(envelope(await runList(builds, "--json")).nextActions).toEqual([
        readItsLog,
      ]);
    });
  });

  it("points to the newest GitHub Actions build's log when the shown failure has none", async () => {
    const result = await runList(
      [PREVIEW_BUILD, { ...FAILED_BUILD, id: "bld_ci", state: "succeeded" }],
      "--json",
    );

    expect(envelope(result).nextActions).toEqual([
      PUSH_AGAIN,
      {
        kind: "run-command",
        label: "Read the log of build bld_ci",
        command: "prisma build logs bld_ci",
      },
    ]);
  });

  it("removes terminal control characters, and keeps newlines and tabs", async () => {
    const result = await runList([
      {
        ...PREVIEW_BUILD,
        errorMessage:
          "\u001b[31mfirst\u001b[0m\r\n\tsec\u0007ond\u001b]0;title\u0007\u001b[2J",
      },
    ]);

    expect(result.stderr).toContain("\nfirst\n\tsecond\n");
  });

  it("starts a new line where the output redrew one", async () => {
    const result = await runList([
      { ...PREVIEW_BUILD, errorMessage: "10%\r20%\r\r\ndone" },
    ]);

    expect(result.stderr).toContain("\n10%\n20%\ndone\n");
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

  it("prints a readable log of a failed build without its recorded reason", async () => {
    const calls: Call[] = [];
    const result = await makeCli(buildClient({}, calls)).run([
      "build",
      "logs",
      "bld_2",
    ]);

    expect(calls.map((call) => call.path)).toEqual([
      "/v1/builds/{buildId}/logs",
    ]);
    expect(result.stdout).toBe(`${LOG.lines.join("\n")}\n`);
    expect(result.stderr).toBe(
      [
        "build:   bld_2",
        "job:     deploy",
        "result:  failure",
        `url:     ${LOG.job.url}`,
        "",
        ...LOG.lines,
        "",
      ].join("\n"),
    );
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

  it.each([
    ["human", [], "stderr"],
    ["markdown", ["--format", "markdown"], "stdout"],
  ] as const)("says why a build with no log failed in %s output", async (_format, flags, stream) => {
    const result = await makeCli(
      refusedLog(422, () => ({ data: { data: PREVIEW_BUILD } })),
    ).run(["build", "logs", PREVIEW_BUILD.id, ...flags]);

    expect(result.exitCode).toBe(2);
    expect(result[stream]).toContain(NO_LOG);
    for (const command of VARIABLE_COMMANDS) {
      expect(result[stream]).toContain(command);
    }
    expect(result[stream]).toContain(PUSH_AGAIN.label);
    expect(result[stream]).not.toContain("--log-level verbose");
  });

  it("adds the reason to the API's message, and keeps its meta", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      refusedLog(422, () => ({ data: { data: PREVIEW_BUILD } }), calls),
    ).run(["build", "logs", PREVIEW_BUILD.id, "--json"]);

    expect(calls.at(-1)?.init.params).toEqual({
      path: { buildId: PREVIEW_BUILD.id },
    });
    expect(envelope(result)).toMatchObject({
      ok: false,
      error: {
        code: "BUILD.API_ERROR",
        why: `${NO_LOG}\nThe build failed at step DEPLOY.PREFLIGHT_FAILED, for this reason:\n${PREFLIGHT_MESSAGE}`,
        meta: { status: 422, apiCode: "invalid" },
        nextActions: [PUSH_AGAIN],
      },
    });
  });

  it("suggests no push for a failed 'prisma deploy'", async () => {
    const result = await makeCli(
      refusedLog(422, () => ({
        data: { data: { ...PREVIEW_BUILD, source: "cli" } },
      })),
    ).run(["build", "logs", PREVIEW_BUILD.id, "--json"]);

    expect(envelope(result).nextActions).toEqual([]);
  });

  it.each([
    ["webhook", PUSH_AGAIN],
    ["cli", VERBOSE],
  ])("says that Prisma recorded no reason for a failed %s build without one", async (source, action) => {
    const result = await makeCli(
      refusedLog(422, () => ({
        data: { data: { ...PREVIEW_BUILD, source, errorMessage: null } },
      })),
    ).run(["build", "logs", PREVIEW_BUILD.id, "--json"]);

    expect(envelope(result)).toMatchObject({
      error: {
        code: "BUILD.API_ERROR",
        why: `${NO_LOG}\nThe build failed at step DEPLOY.PREFLIGHT_FAILED. Prisma recorded no reason.`,
        meta: { status: 422, apiCode: "invalid" },
        nextActions: [action],
      },
    });
  });

  it.each<[string, () => unknown]>([
    [
      "the build succeeded",
      () => ({ data: { data: { ...PREVIEW_BUILD, state: "succeeded" } } }),
    ],
    [
      "reading the build is refused",
      () => ({
        error: { error: { code: "forbidden", message: "No access" } },
        response: new Response(null, { status: 403 }),
      }),
    ],
    [
      "reading the build throws",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])("reports only the API's message when %s", async (_case, build) => {
    const result = await makeCli(refusedLog(422, build)).run([
      "build",
      "logs",
      PREVIEW_BUILD.id,
      "--json",
    ]);

    expect(envelope(result)).toMatchObject({
      error: {
        code: "BUILD.API_ERROR",
        why: NO_LOG,
        meta: { status: 422, apiCode: "invalid" },
        nextActions: [VERBOSE],
      },
    });
  });

  it.each([
    404, 500, 503,
  ])("does not read the build when the log answers %i", async (status) => {
    const calls: Call[] = [];
    const result = await makeCli(
      refusedLog(status, () => ({ data: { data: PREVIEW_BUILD } }), calls),
    ).run(["build", "logs", PREVIEW_BUILD.id, "--json"]);

    expect(calls.map((call) => call.path)).toEqual([
      "/v1/builds/{buildId}/logs",
    ]);
    expect(result.stdout).not.toContain("Deploy failed.");
  });
});
