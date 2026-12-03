/**
 * `prisma init --db`: the opt-in database step after init's local ones.
 * The browser sign-in is mocked at `performLogin`; the Management API is
 * a scripted client. Without `--db`, init must not touch either.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ManagementApiClient, StreamEvent } from "@prisma/cli-engine";
import { createTestCli, mintTestJwt } from "@prisma/cli-engine/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { performLogin } from "../src/auth/operations";
import { type InitResult, initCommand } from "../src/commands/init";
import { INIT_DB_UTM_MEDIUM } from "../src/commands/init-db";
import {
  isolateModuleResolution,
  makeProjectRoot,
} from "./helpers/skills-fixture";

vi.mock("../src/auth/operations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/auth/operations")>()),
  performLogin: vi.fn(),
}));

isolateModuleResolution();

beforeEach(() => {
  vi.mocked(performLogin).mockReset();
});

/** The credential's claim carries the bare workspace id; the API answers
 *  with the `wksp_`-prefixed form. */
const WORKSPACE_ID = "ws_1";
const API_WORKSPACE_ID = `wksp_${WORKSPACE_ID}`;

const SESSION = {
  workspaceId: WORKSPACE_ID,
  workspaceName: "Acme Inc",
  credential: {
    token: mintTestJwt({ sub: "usr_1", workspace_id: WORKSPACE_ID }),
    refreshToken: undefined,
    expiresAt: undefined,
  },
};

const LINKED_PROJECT = {
  id: "proj_1",
  name: "Billing",
  workspace: { id: API_WORKSPACE_ID, name: "Acme Inc" },
};

const CREATED_PROJECT = {
  id: "proj_new",
  name: "my-app",
  defaultRegion: "us-east-1",
  workspace: { id: API_WORKSPACE_ID, name: "Acme Inc" },
};

const CONNECTION_URL = "postgres://user:pass@db.prisma.io:5432/postgres";

function createdDatabase(projectId: string, name: string) {
  return {
    id: "db_new",
    name,
    projectId,
    branchGitName: "main",
    region: "eu-central-1",
    status: "ready",
    connections: [
      {
        id: "con_new",
        name: "primary",
        databaseId: "db_new",
        connectionString: CONNECTION_URL,
      },
    ],
  };
}

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}

function client(calls: Call[]): ManagementApiClient {
  const dispatch = (
    method: string,
    apiPath: string,
    init: { body?: Record<string, unknown> } | undefined,
  ) => {
    calls.push({ method, path: apiPath, body: init?.body });
    if (method === "GET" && apiPath === "/v1/projects") {
      return { data: { data: [LINKED_PROJECT, CREATED_PROJECT] } };
    }
    if (method === "POST" && apiPath === "/v1/projects") {
      return { data: { data: CREATED_PROJECT } };
    }
    if (method === "POST" && apiPath === "/v1/databases") {
      const body = init?.body ?? {};
      return {
        data: {
          data: createdDatabase(String(body.projectId), String(body.name)),
        },
      };
    }
    return { data: { data: {} } };
  };
  return {
    GET: async (apiPath: string, init: never) => dispatch("GET", apiPath, init),
    POST: async (apiPath: string, init: never) =>
      dispatch("POST", apiPath, init),
    PATCH: async (apiPath: string, init: never) =>
      dispatch("PATCH", apiPath, init),
    DELETE: async (apiPath: string, init: never) =>
      dispatch("DELETE", apiPath, init),
  } as unknown as ManagementApiClient;
}

function makeCli(calls: Call[], signedIn: boolean) {
  return createTestCli({
    commands: { init: initCommand },
    ...(signedIn
      ? { sessions: [SESSION], selectedWorkspaceId: WORKSPACE_ID }
      : {}),
    managementApi: { client: client(calls) },
    // Interactivity must not depend on the CI the suite happens to run in.
    isCI: false,
    now: () => new Date(0),
  });
}

async function linkedRoot(): Promise<string> {
  const root = await makeProjectRoot("init-db-");
  await mkdir(path.join(root, ".prisma"), { recursive: true });
  await writeFile(
    path.join(root, ".prisma", "local.json"),
    `${JSON.stringify({ workspaceId: WORKSPACE_ID, projectId: LINKED_PROJECT.id }, null, 2)}\n`,
    "utf8",
  );
  return root;
}

/** `init --db` decides whether it can wait for a browser sign-in from the
 *  process's own stdin, as `auth login` does, so the tests set it. */
async function withStdinTty<T>(
  isTTY: boolean,
  run: () => Promise<T>,
): Promise<T> {
  const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", {
    value: isTTY,
    configurable: true,
  });
  try {
    return await run();
  } finally {
    if (original === undefined) {
      Reflect.deleteProperty(process.stdin, "isTTY");
    } else {
      Object.defineProperty(process.stdin, "isTTY", original);
    }
  }
}

function errorOf(frames: ReadonlyArray<{ kind: string }>) {
  const frame = frames.at(-1) as Extract<StreamEvent, { kind: "result" }>;
  return frame.envelope.ok ? undefined : frame.envelope.error;
}

function postsTo(calls: readonly Call[], apiPath: string): Call[] {
  return calls.filter(
    (call) => call.method === "POST" && call.path === apiPath,
  );
}

describe("init without --db", () => {
  it("calls no API and reports no database", async () => {
    const calls: Call[] = [];
    const root = await makeProjectRoot("init-db-");
    const run = await makeCli(calls, true).run(["init"], { cwd: root });

    expect(run.exitCode).toBe(0);
    expect(calls).toEqual([]);
    expect(run.presented?.data as InitResult).not.toHaveProperty("database");
    expect(run.presented?.presentation.stdout).toEqual([]);
  });

  it.each([
    [["--name", "my-app"], "--name"],
    [["--region", "eu-central-1"], "--region"],
  ])("refuses %j as a usage error and writes nothing", async (argv, named) => {
    const calls: Call[] = [];
    const root = await makeProjectRoot("init-db-");
    const before = await readFile(path.join(root, "package.json"), "utf8");
    const run = await makeCli(calls, true).run(["init", ...argv, "--json"], {
      cwd: root,
    });

    expect(run.exitCode).toBe(2);
    expect(errorOf(run.json)).toMatchObject({
      code: "CLI.INVALID_ARGUMENTS",
      summary: `${named} only applies together with --db.`,
    });
    expect(await readFile(path.join(root, "package.json"), "utf8")).toBe(
      before,
    );
    expect(calls).toEqual([]);
  });
});

describe("init --db", () => {
  it("creates and links a Project, then a database, and prints its URL on stdout", async () => {
    const calls: Call[] = [];
    const root = await makeProjectRoot("init-db-");
    const run = await makeCli(calls, true).run(
      ["init", "--db", "--name", "my-app", "--region", "eu-central-1"],
      { cwd: root, isTty: { stdout: true } },
    );

    expect(run.exitCode).toBe(0);
    expect(performLogin).not.toHaveBeenCalled();
    expect(postsTo(calls, "/v1/projects")).toHaveLength(1);
    expect(postsTo(calls, "/v1/projects")[0]?.body).toMatchObject({
      name: "my-app",
    });
    expect(postsTo(calls, "/v1/databases")[0]?.body).toMatchObject({
      projectId: "proj_new",
      name: "my-app",
      region: "eu-central-1",
    });

    const result = run.presented?.data as InitResult;
    expect(result.database).toMatchObject({
      signIn: "existing",
      project: { id: "proj_new", name: "my-app", action: "created" },
      database: {
        projectId: "proj_new",
        database: { id: "db_new", name: "my-app" },
        connectionString: CONNECTION_URL,
      },
    });
    expect(run.presented?.presentation.stdout).toEqual([CONNECTION_URL]);
    expect(
      JSON.parse(
        await readFile(path.join(root, ".prisma", "local.json"), "utf8"),
      ),
    ).toEqual({ workspaceId: WORKSPACE_ID, projectId: "proj_new" });
  });

  it("names the Project and database after the directory when --name is absent", async () => {
    const calls: Call[] = [];
    const root = await makeProjectRoot("init-db-");
    const run = await makeCli(calls, true).run(["init", "--db"], {
      cwd: root,
    });

    expect(run.exitCode).toBe(0);
    expect(postsTo(calls, "/v1/projects")[0]?.body).toMatchObject({
      name: path.basename(root),
    });
    expect(postsTo(calls, "/v1/databases")[0]?.body).toMatchObject({
      name: path.basename(root),
    });
  });

  it("adds the database to the Project the directory is already linked to", async () => {
    const calls: Call[] = [];
    const root = await linkedRoot();
    const run = await makeCli(calls, true).run(["init", "--db"], {
      cwd: root,
    });

    expect(run.exitCode).toBe(0);
    expect(postsTo(calls, "/v1/projects")).toEqual([]);
    expect(postsTo(calls, "/v1/databases")[0]?.body).toMatchObject({
      projectId: LINKED_PROJECT.id,
    });
    expect((run.presented?.data as InitResult).database?.project).toEqual({
      id: LINKED_PROJECT.id,
      name: LINKED_PROJECT.name,
      action: "existing",
    });
  });

  it("fails like postgres create when signed out in CI, even at a terminal", async () => {
    const calls: Call[] = [];
    const root = await makeProjectRoot("init-db-");
    const cli = createTestCli({
      commands: { init: initCommand },
      managementApi: { client: client(calls) },
      isCI: true,
      now: () => new Date(0),
    });
    const run = await withStdinTty(true, () =>
      cli.run(["init", "--db", "--json"], {
        cwd: root,
        isTty: { stdin: true },
      }),
    );

    expect(run.exitCode).toBe(2);
    expect(errorOf(run.json)).toMatchObject({
      code: "CLI.CREDENTIALS_REQUIRED",
    });
    expect(performLogin).not.toHaveBeenCalled();
  });

  it("fails like postgres create when signed out and the run cannot ask", async () => {
    const calls: Call[] = [];
    const root = await makeProjectRoot("init-db-");
    const run = await withStdinTty(false, () =>
      makeCli(calls, false).run(["init", "--db", "--json"], {
        cwd: root,
        isTty: { stdin: false },
      }),
    );

    expect(run.exitCode).toBe(2);
    expect(errorOf(run.json)).toMatchObject({
      code: "CLI.CREDENTIALS_REQUIRED",
    });
    expect(performLogin).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("signs in through the browser when signed out in an interactive run", async () => {
    vi.mocked(performLogin).mockResolvedValue(SESSION.credential);
    const calls: Call[] = [];
    const root = await makeProjectRoot("init-db-");
    const cli = makeCli(calls, false);
    const run = await withStdinTty(true, () =>
      cli.run(["init", "--db", "--name", "my-app"], {
        cwd: root,
        isTty: { stdin: true, stdout: true, stderr: true },
      }),
    );

    expect(run.exitCode).toBe(0);
    expect(performLogin).toHaveBeenCalledTimes(1);
    expect(vi.mocked(performLogin).mock.calls[0]?.[2]).toMatchObject({
      utmMedium: INIT_DB_UTM_MEDIUM,
    });
    expect(INIT_DB_UTM_MEDIUM).toBe("command-init-db");
    expect(
      cli.credentialManager.state().sessions.map((s) => s.workspaceId),
    ).toEqual([WORKSPACE_ID]);
    expect((run.presented?.data as InitResult).database?.signIn).toBe(
      "browser",
    );
    expect(postsTo(calls, "/v1/databases")).toHaveLength(1);
  });
});
