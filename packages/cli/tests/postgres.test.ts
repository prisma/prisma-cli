import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ManagementApiClient } from "@prisma/cli-engine";
import { createTestCli, mintTestJwt } from "@prisma/cli-engine/testing";
import { describe, expect, it } from "vitest";
import { postgresBackupListCommand } from "../src/commands/postgres/backup-list";
import { postgresBackupRestoreCommand } from "../src/commands/postgres/backup-restore";
import { postgresConnectionCreateCommand } from "../src/commands/postgres/connection-create";
import { postgresConnectionDeleteCommand } from "../src/commands/postgres/connection-delete";
import { postgresConnectionListCommand } from "../src/commands/postgres/connection-list";
import { postgresConnectionRotateCommand } from "../src/commands/postgres/connection-rotate";
import { postgresCreateCommand } from "../src/commands/postgres/create";
import { postgresDeleteCommand } from "../src/commands/postgres/delete";
import { postgresListCommand } from "../src/commands/postgres/list";
import {
  parseTargetTime,
  postgresPitrRestoreCommand,
  TargetTimeInvalidError,
  TargetTimeMissingError,
} from "../src/commands/postgres/pitr-restore";
import { postgresPitrShowCommand } from "../src/commands/postgres/pitr-show";
import { postgresShowCommand } from "../src/commands/postgres/show";
import { postgresUsageCommand } from "../src/commands/postgres/usage";
import {
  type AddressFixture,
  addressListing,
} from "./helpers/fake-address-api";
import { printedResult } from "./helpers/printed-result";

const ACME_SESSION = {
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

interface RawDatabase {
  id: string;
  name: string;
  projectId?: string;
  branchGitName?: string | null;
  branchId?: string | null;
  region?: string | null;
  status?: string | null;
  isDefault?: boolean | null;
  createdAt?: string | null;
  connections?: unknown[];
}

const DB_ONE: RawDatabase = {
  id: "db_1",
  name: "acme-production",
  projectId: "proj_1",
  branchGitName: "main",
  region: "us-east-1",
  status: "ready",
  isDefault: true,
};

const DB_TWO: RawDatabase = {
  id: "db_2",
  name: "acme-preview",
  projectId: "proj_1",
  branchGitName: null,
  region: null,
  status: null,
  isDefault: false,
};

interface Call {
  readonly method: string;
  readonly path: string;
  readonly init: {
    params?: { path?: Record<string, string>; query?: Record<string, unknown> };
    body?: unknown;
  };
}

type Responder = (call: Call) => unknown;

interface PostgresClientSpec {
  readonly databases?: RawDatabase[];
  readonly connections?: unknown[];
  readonly calls?: Call[];
  readonly routes?: Readonly<Record<string, Responder>>;
}

function apiFailure(status: number, body?: unknown) {
  return {
    error: body ?? { error: { message: "boom" } },
    response: new Response(null, { status }),
  };
}

function postgresClient(spec: PostgresClientSpec = {}): ManagementApiClient {
  const databases = spec.databases ?? [DB_ONE, DB_TWO];
  const page = { hasMore: false, nextCursor: null };

  const routes: Record<string, Responder | undefined> = {
    "GET /v1/projects": () => ({ data: { data: PROJECTS } }),
    "GET /v1/databases": () => ({
      data: { data: databases, pagination: page },
    }),
    "GET /v1/databases/{databaseId}": (call) => {
      const id = call.init.params?.path?.databaseId;
      const found = databases.find((database) => database.id === id);
      return found
        ? { data: { data: found } }
        : { error: undefined, response: new Response(null, { status: 404 }) };
    },
    "GET /v1/databases/{databaseId}/connections": () => ({
      data: { data: spec.connections ?? [] },
    }),
    "GET /v1/connections/{id}": (call) => ({
      data: {
        data: {
          id: call.init.params?.path?.id,
          name: "primary",
          createdAt: "2026-06-01T00:00:00.000Z",
          database: { id: "db_1", name: "acme-production" },
          service: null,
          variables: [],
        },
      },
    }),
    ...spec.routes,
  };

  const dispatch = (method: string, apiPath: string, init: Call["init"]) => {
    const call: Call = { method, path: apiPath, init: init ?? {} };
    spec.calls?.push(call);
    const route = routes[`${method} ${apiPath}`];
    return route ? route(call) : { data: { data: {} } };
  };

  return {
    GET: async (apiPath: string, init: Call["init"]) =>
      dispatch("GET", apiPath, init),
    POST: async (apiPath: string, init: Call["init"]) =>
      dispatch("POST", apiPath, init),
    PATCH: async (apiPath: string, init: Call["init"]) =>
      dispatch("PATCH", apiPath, init),
    DELETE: async (apiPath: string, init: Call["init"]) =>
      dispatch("DELETE", apiPath, init),
  } as unknown as ManagementApiClient;
}

function makeCli(client: ManagementApiClient, signedIn = true) {
  return createTestCli({
    commands: {
      "postgres list": postgresListCommand,
      "postgres show": postgresShowCommand,
      "postgres create": postgresCreateCommand,
      "postgres usage": postgresUsageCommand,
      "postgres backup restore": postgresBackupRestoreCommand,
      "postgres pitr show": postgresPitrShowCommand,
      "postgres pitr restore": postgresPitrRestoreCommand,
      "postgres delete": postgresDeleteCommand,
      "postgres backup list": postgresBackupListCommand,
      "postgres connection list": postgresConnectionListCommand,
      "postgres connection create": postgresConnectionCreateCommand,
      "postgres connection rotate": postgresConnectionRotateCommand,
      "postgres connection delete": postgresConnectionDeleteCommand,
    },
    groups: {
      postgres: { brief: "Manage Prisma Postgres databases for a project" },
      "postgres backup": { brief: "Inspect platform-created database backups" },
      "postgres pitr": { brief: "Restore a database to a time" },
      "postgres connection": {
        brief: "Manage one-time-view database connection strings",
      },
    },
    ...(signedIn
      ? {
          sessions: [ACME_SESSION],
          selectedWorkspaceId: ACME_SESSION.workspaceId,
        }
      : {}),
    managementApi: { client },
    now: () => new Date(0),
  });
}

/** Every project-scoped command resolves the project from the local
 *  pin, so the runs need a pinned directory. */
async function pinnedCwd() {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "postgres-test-"));
  await mkdir(path.join(cwd, ".prisma"), { recursive: true });
  await writeFile(
    path.join(cwd, ".prisma", "local.json"),
    `${JSON.stringify({ workspaceId: "ws_1", projectId: "proj_1" }, null, 2)}\n`,
    "utf8",
  );
  return cwd;
}

function unpinnedCwd() {
  return mkdtemp(path.join(os.tmpdir(), "postgres-unpinned-"));
}

function blocks(presented: unknown) {
  const value = presented as
    | { presentation: { human: Array<{ kind: string }> } }
    | undefined;
  return value?.presentation.human ?? [];
}

const PLAN_LIMIT_BODY = { error: { code: "planLimitReached" } };

describe("prisma postgres list", () => {
  it("lists the project's databases sorted by branch, name and id", async () => {
    const result = await makeCli(postgresClient()).run(["postgres", "list"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(
      blocks(result.presented).find((block) => block.kind === "table"),
    ).toEqual({
      kind: "table",
      columns: ["Name", "Branch", "Region", "Status", "Id"],
      rows: [
        ["acme-preview", "unscoped", "unknown", "unknown", "db_2"],
        ["acme-production", "main", "us-east-1", "ready", "db_1"],
      ],
    });
    // The human table shows the reader "unscoped" and "unknown"; the
    // stdout lane carries the values, so an absent branch, region or
    // status is an empty field (conventions §8, Option A channel).
    expect(result.presented?.presentation.stdout).toEqual([
      "acme-preview\t\t\t\tdb_2",
      "acme-production\tmain\tus-east-1\tready\tdb_1",
    ]);
  });

  it("does not call a branch-scoped database unscoped when only its name is absent", async () => {
    // The shape the live API actually returns: a branch id, and none of
    // the four spellings of the branch name the CLI looks for. Reading
    // that as "unscoped" told the user the database belongs to no
    // branch, which is a different claim from not knowing its name.
    const result = await makeCli(
      postgresClient({
        databases: [
          {
            ...DB_ONE,
            branchGitName: undefined,
            branchId: "br_wj8iwh5foody6aqr82kp0mol",
          },
        ],
      }),
    ).run(["postgres", "list"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(
      blocks(result.presented).find((block) => block.kind === "table"),
    ).toEqual({
      kind: "table",
      columns: ["Name", "Branch", "Region", "Status", "Id"],
      rows: [
        [
          "acme-production",
          "br_wj8iwh5foody6aqr82kp0mol",
          "us-east-1",
          "ready",
          "db_1",
        ],
      ],
    });
  });

  it("reports a database with no branch at all as unscoped", async () => {
    const result = await makeCli(
      postgresClient({
        databases: [
          { ...DB_ONE, branchGitName: undefined, branchId: undefined },
        ],
      }),
    ).run(["postgres", "list"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(
      blocks(result.presented).find((block) => block.kind === "table"),
    ).toEqual({
      kind: "table",
      columns: ["Name", "Branch", "Region", "Status", "Id"],
      rows: [["acme-production", "unscoped", "us-east-1", "ready", "db_1"]],
    });
  });

  it("reports an absent status as unknown even for the default database", async () => {
    const result = await makeCli(
      postgresClient({
        databases: [{ ...DB_ONE, status: null, isDefault: true }],
      }),
    ).run(["postgres", "list"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    // Being the project's default says nothing about whether the
    // database is running, so it must never fill the Status cell: a
    // reader could not tell that substitution from a real status, and a
    // stopped database read as healthy.
    expect(
      blocks(result.presented).find((block) => block.kind === "table"),
    ).toEqual({
      kind: "table",
      columns: ["Name", "Branch", "Region", "Status", "Id"],
      rows: [["acme-production", "main", "us-east-1", "unknown", "db_1"]],
    });
    expect(result.presented?.presentation.stdout).toEqual([
      "acme-production\tmain\tus-east-1\t\tdb_1",
    ]);
  });

  it("renders an empty-state list block", async () => {
    const result = await makeCli(postgresClient({ databases: [] })).run(
      ["postgres", "list"],
      { cwd: await pinnedCwd(), isTty: { stdout: true } },
    );

    expect(blocks(result.presented)).toContainEqual({
      kind: "summary",
      status: "info",
      text: "No databases found.",
    });
    expect(result.presented?.presentation.stdout).toEqual([]);
  });

  it("passes --branch through to the list query", async () => {
    const calls: Call[] = [];
    const result = await makeCli(postgresClient({ calls })).run(
      ["postgres", "list", "--branch", "feature/foo"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls.find((call) => call.path === "/v1/databases")?.init.params?.query,
    ).toMatchObject({ projectId: "proj_1", branchGitName: "feature/foo" });
    expect(result.presented?.data).toMatchObject({ branchName: "feature/foo" });
  });

  it("serializes the legacy list envelope in json mode", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "list", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "postgres.list",
      result: {
        context: { project: { id: "proj_1", name: "Billing" } },
        items: [
          { name: "acme-preview", id: "db_2", isDefault: false },
          { name: "acme-production", id: "db_1", isDefault: true },
        ],
        count: 2,
      },
    });
  });

  // The project resolver raises its own PROJECT.* structured error, and
  // the postgres commands let it through untouched.
  it("reports an unbound directory as PROJECT.SETUP_REQUIRED", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "list", "--json"],
      { cwd: await unpinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.SETUP_REQUIRED",
        summary: "Choose a Project before running this command",
      },
    });
  });

  it("reports a 5xx answer as POSTGRES.API_ERROR with its status only, and nothing from the answer", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases": () =>
            apiFailure(500, {
              error: { code: "internalError", message: "Backend exploded." },
            }),
        },
      }),
    ).run(["postgres", "list", "--json"], { cwd: await pinnedCwd() });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.API_ERROR",
        summary: "Failed to list databases",
        why: "The Management API failed with status 500, for reasons we are not sure about. You can try again, or contact support.",
        meta: { status: 500 },
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Re-run with --log-level verbose for the underlying API response details.",
          },
        ],
      },
    });
  });

  it("maps a plan-limit failure to POSTGRES.PLAN_LIMIT_REACHED", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases": () => apiFailure(402, PLAN_LIMIT_BODY),
          "GET /v1/workspaces/{id}/subscription": () => ({
            data: {
              data: {
                planName: "Starter",
                usageBlocked: true,
                upgradeUrl: "https://console.prisma.io/upgrade",
              },
            },
          }),
        },
      }),
    ).run(["postgres", "list", "--json"], { cwd: await pinnedCwd() });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.PLAN_LIMIT_REACHED",
        summary: "Workspace plan limit reached",
        why: "Database operations are blocked because this workspace has used the operations included in its plan. This is a workspace plan limit, not a Prisma outage.",
        meta: {
          workspaceId: "ws_1",
          blockedFeature: null,
          planName: "Starter",
          usageBlocked: true,
          upgradeUrl: "https://console.prisma.io/upgrade",
        },
        nextActions: [
          {
            kind: "user-choice",
            label: "Upgrade the workspace plan",
            reason:
              "Upgrade at https://console.prisma.io/upgrade (current plan: Starter).",
          },
        ],
      },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(postgresClient(), false).run([
      "postgres",
      "list",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("prisma postgres show", () => {
  it("shows a database addressed by id", async () => {
    const result = await makeCli(
      postgresClient({
        connections: [{ id: "conn_1", name: "primary", databaseId: "db_1" }],
      }),
    ).run(["postgres", "show", "db_1"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(
      blocks(result.presented).find((block) => block.kind === "fields"),
    ).toEqual({
      kind: "fields",
      rows: [
        { label: "project", value: "Billing" },
        { label: "database", value: "acme-production" },
        { label: "id", value: "db_1" },
        { label: "branch", value: "main" },
        { label: "region", value: "us-east-1" },
        { label: "status", value: "ready" },
        { label: "connections", value: "1" },
      ],
    });
    // The card shows the reader "unscoped"/"unknown" where a value is
    // absent; stdout mirrors the same labels with raw values.
    expect(result.presented?.presentation.stdout).toEqual([
      "project\tBilling",
      "database\tacme-production",
      "id\tdb_1",
      "branch\tmain",
      "region\tus-east-1",
      "status\tready",
      "connections\t1",
    ]);
  });

  it("shows a database addressed by name", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "show", "acme-preview"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(result.presented?.data).toMatchObject({
      database: { id: "db_2", name: "acme-preview" },
    });
  });

  it("reports an absent status as unknown even for the default database", async () => {
    const result = await makeCli(
      postgresClient({
        databases: [{ ...DB_ONE, status: null, isDefault: true }],
      }),
    ).run(["postgres", "show", "db_1"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(
      blocks(result.presented).find((block) => block.kind === "fields"),
    ).toEqual({
      kind: "fields",
      rows: [
        { label: "project", value: "Billing" },
        { label: "database", value: "acme-production" },
        { label: "id", value: "db_1" },
        { label: "branch", value: "main" },
        { label: "region", value: "us-east-1" },
        { label: "status", value: "unknown" },
        { label: "connections", value: "0" },
      ],
    });
    expect(
      result.presented?.presentation.stdout.some((line) =>
        line.startsWith("status\t"),
      ),
    ).toBe(false);
  });

  it("fails when the follow-up read says the database is gone", async () => {
    // The list call finds it and the read that follows returns 404,
    // which is the API saying it no longer exists. The command used to
    // continue with the row from the list, so `postgres delete` could
    // name a database in its confirmation prompt that was already gone.
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases/{databaseId}": () => ({
            error: undefined,
            response: new Response(null, { status: 404 }),
          }),
        },
      }),
    ).run(["postgres", "show", "db_1", "--json"], { cwd: await pinnedCwd() });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.NOT_FOUND",
        summary: "Database not found",
        why: '"acme-production" (db_1) was listed for project "Billing", but reading it returned 404. It was most likely removed while this command was running.',
      },
    });
  });

  it("maps an unknown database to POSTGRES.NOT_FOUND with the scope", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "show", "nope", "--branch", "main", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.NOT_FOUND",
        summary: "Database not found",
        why: 'No database matched "nope" in project "Billing" on branch "main".',
        nextActions: [
          {
            kind: "user-choice",
            label: "Pass a database id or name from prisma postgres list.",
          },
          {
            kind: "run-command",
            command: "prisma postgres list",
          },
        ],
      },
    });
  });

  it("maps duplicate names to POSTGRES.AMBIGUOUS with the matches", async () => {
    const result = await makeCli(
      postgresClient({
        databases: [DB_ONE, { ...DB_TWO, name: "acme-production" }],
      }),
    ).run(["postgres", "show", "acme-production", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.AMBIGUOUS",
        summary: "Database resolution is ambiguous",
        meta: {
          matches: [
            { id: "db_1", name: "acme-production", branchName: "main" },
            { id: "db_2", name: "acme-production", branchName: null },
          ],
        },
      },
    });
  });

  it("returns the show result in json mode", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "show", "db_1", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "postgres.show",
      result: {
        project: { id: "proj_1", name: "Billing" },
        database: { id: "db_1" },
        connections: [],
      },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(postgresClient(), false).run([
      "postgres",
      "show",
      "db_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

const CREATED_DATABASE = {
  id: "db_new",
  name: "my-db",
  projectId: "proj_1",
  branchGitName: "main",
  region: "eu-central-1",
  status: "creating",
  connections: [
    {
      id: "conn_new",
      name: "primary",
      databaseId: "db_new",
      connectionString: "postgres://user:pass@host/db",
    },
  ],
};

describe("prisma postgres create", () => {
  it("prints the one-time URL on stdout and masks it in the card", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      postgresClient({
        calls,
        routes: {
          "POST /v1/databases": () => ({ data: { data: CREATED_DATABASE } }),
        },
      }),
    ).run(
      [
        "postgres",
        "create",
        "my-db",
        "--branch",
        "main",
        "--region",
        "eu-central-1",
      ],
      { cwd: await pinnedCwd(), isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls.find(
        (call) => call.path === "/v1/databases" && call.method === "POST",
      )?.init.body,
    ).toMatchObject({
      projectId: "proj_1",
      name: "my-db",
      source: { type: "empty" },
      branchGitName: "main",
      region: "eu-central-1",
    });
    expect(result.presented?.presentation.stdout).toEqual([
      "postgres://user:pass@host/db",
    ]);
    expect(blocks(result.presented)).toEqual([
      {
        kind: "summary",
        status: "ok",
        text: 'Created database "my-db" in Billing / main.',
      },
      {
        kind: "list",
        items: ["The connection URL below is shown once, so save it now."],
      },
      {
        kind: "fields",
        rows: [
          {
            label: "connection URL",
            value: "postgres://user:pass@host/db",
          },
        ],
      },
    ]);
  });

  it("rejects a whitespace-only name", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "create", "   ", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.NAME_REQUIRED",
        summary: "Database name required",
        why: "Database create needs a non-empty name.",
        nextActions: [
          { kind: "user-choice", label: "Pass a database name." },
          {
            kind: "run-command",
            command: "prisma postgres create <name>",
          },
        ],
      },
    });
  });

  it("maps a create response without a connection", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/databases": () => ({
            data: { data: { ...CREATED_DATABASE, connections: [] } },
          }),
        },
      }),
    ).run(["postgres", "create", "my-db", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.CONNECTION_MISSING",
        summary: "Created database did not return a connection string",
        why: "The Management API created the database but did not include the one-time connection payload.",
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Create a connection explicitly with prisma postgres connection create <database>.",
          },
          {
            kind: "run-command",
            command: "prisma postgres connection create db_new",
          },
        ],
      },
    });
  });

  it("maps a connection without a connection string", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/databases": () => ({
            data: {
              data: {
                ...CREATED_DATABASE,
                connections: [{ id: "conn_new", name: "primary" }],
              },
            },
          }),
        },
      }),
    ).run(["postgres", "create", "my-db", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.CONNECTION_STRING_MISSING",
        summary: "Created connection did not return a connection string",
      },
    });
  });

  it("maps a plan-limit create failure without a subscription lookup result", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/databases": () => apiFailure(402, PLAN_LIMIT_BODY),
          "GET /v1/workspaces/{id}/subscription": () => apiFailure(500),
        },
      }),
    ).run(["postgres", "create", "my-db", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.PLAN_LIMIT_REACHED",
        nextActions: [
          {
            kind: "user-choice",
            label: "Upgrade the workspace plan",
            reason:
              "Open Prisma Console and upgrade the affected workspace plan.",
          },
        ],
      },
    });
  });

  it("carries the connection string in the json envelope", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/databases": () => ({ data: { data: CREATED_DATABASE } }),
        },
      }),
    ).run(["postgres", "create", "my-db", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "postgres.create",
      result: {
        project: { id: "proj_1", name: "Billing" },
        database: { id: "db_new", name: "my-db" },
        connection: { id: "conn_new", name: "primary" },
        connectionString: "postgres://user:pass@host/db",
      },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(postgresClient(), false).run([
      "postgres",
      "create",
      "my-db",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

const USAGE_BODY = {
  period: {
    start: "2026-06-01T00:00:00.000Z",
    end: "2026-06-30T23:59:59.999Z",
  },
  metrics: {
    operations: { used: 1200, unit: "ops" },
    storage: { used: 3, unit: "GiB" },
  },
  generatedAt: "2026-07-01T00:00:00.000Z",
};

describe("prisma postgres usage", () => {
  it("shows the usage card", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases/{databaseId}/usage": () => ({ data: USAGE_BODY }),
        },
      }),
    ).run(["postgres", "usage", "db_1"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(
      blocks(result.presented).find((block) => block.kind === "fields"),
    ).toEqual({
      kind: "fields",
      rows: [
        { label: "project", value: "Billing" },
        { label: "database", value: "acme-production" },
        { label: "id", value: "db_1" },
        {
          label: "period",
          value: "2026-06-01T00:00:00.000Z to 2026-06-30T23:59:59.999Z",
        },
        { label: "operations", value: "1200 ops" },
        { label: "storage", value: "3 GiB" },
        { label: "generated", value: "2026-07-01T00:00:00.000Z" },
      ],
    });
    // The card glues each metric to its unit and the period bounds into
    // one sentence; stdout carries one raw fact per line, units and all
    // bounds being in the --json record.
    expect(result.presented?.presentation.stdout).toEqual([
      "project\tBilling",
      "database\tacme-production",
      "id\tdb_1",
      "period start\t2026-06-01T00:00:00.000Z",
      "period end\t2026-06-30T23:59:59.999Z",
      "operations\t1200",
      "storage\t3",
      "generated\t2026-07-01T00:00:00.000Z",
    ]);
  });

  it("expands date-only bounds to UTC day boundaries", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      postgresClient({
        calls,
        routes: {
          "GET /v1/databases/{databaseId}/usage": () => ({ data: USAGE_BODY }),
        },
      }),
    ).run(
      [
        "postgres",
        "usage",
        "db_1",
        "--from",
        "2026-06-01",
        "--to",
        "2026-06-30",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls.find((call) => call.path === "/v1/databases/{databaseId}/usage")
        ?.init.params?.query,
    ).toEqual({
      startDate: "2026-06-01T00:00:00.000Z",
      endDate: "2026-06-30T23:59:59.999Z",
    });
  });

  it("rejects an invalid --from", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "usage", "db_1", "--from", "2026-02-30", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.USAGE_DATE_INVALID",
        summary: "Invalid usage period",
        meta: { flag: "--from" },
        why: "--from must be an ISO date such as 2026-06-01 or an ISO datetime such as 2026-06-01T12:00:00Z.",
        nextActions: [
          {
            kind: "user-choice",
            label: "Pass an ISO date or datetime to --from.",
          },
          {
            kind: "run-command",
            command:
              "prisma postgres usage <database> --from 2026-06-01 --to 2026-06-30",
          },
        ],
      },
    });
  });

  it("rejects an invalid --to", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "usage", "db_1", "--to", "not-a-date", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.USAGE_DATE_INVALID",
        meta: { flag: "--to" },
        why: "--to must be an ISO date such as 2026-06-01 or an ISO datetime such as 2026-06-01T12:00:00Z.",
      },
    });
  });

  it("rejects a period that runs backwards", async () => {
    const result = await makeCli(postgresClient()).run(
      [
        "postgres",
        "usage",
        "db_1",
        "--from",
        "2026-06-30",
        "--to",
        "2026-06-01",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.USAGE_PERIOD_REVERSED",
        summary: "Invalid usage period",
        why: "--from must not be later than --to.",
      },
    });
  });

  it("returns the usage result in json mode", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases/{databaseId}/usage": () => ({ data: USAGE_BODY }),
        },
      }),
    ).run(["postgres", "usage", "db_1", "--json"], { cwd: await pinnedCwd() });

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "postgres.usage",
      result: {
        project: { id: "proj_1", name: "Billing" },
        database: { id: "db_1" },
        period: USAGE_BODY.period,
        metrics: USAGE_BODY.metrics,
        generatedAt: USAGE_BODY.generatedAt,
      },
    });
  });

  it("carries a metric the API did not report as absent, not as zero", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases/{databaseId}/usage": () => ({
            data: { generatedAt: "2026-07-01T00:00:00.000Z" },
          }),
        },
      }),
    ).run(["postgres", "usage", "db_1"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    // "You used nothing" and "we were not told" are different answers.
    // The card says which one this is, stdout leaves the field empty,
    // and the unit is not guessed at either.
    expect(
      blocks(result.presented).find((block) => block.kind === "fields"),
    ).toEqual({
      kind: "fields",
      rows: [
        { label: "project", value: "Billing" },
        { label: "database", value: "acme-production" },
        { label: "id", value: "db_1" },
        { label: "period", value: "unknown to unknown" },
        { label: "operations", value: "unknown" },
        { label: "storage", value: "unknown" },
        { label: "generated", value: "2026-07-01T00:00:00.000Z" },
      ],
    });
    expect(result.presented?.presentation.stdout).toEqual([
      "project\tBilling",
      "database\tacme-production",
      "id\tdb_1",
      "generated\t2026-07-01T00:00:00.000Z",
    ]);
  });

  it("reports a real zero as a measurement", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases/{databaseId}/usage": () => ({
            data: {
              ...USAGE_BODY,
              metrics: {
                operations: { used: 0, unit: "ops" },
                storage: { used: 0, unit: "GiB" },
              },
            },
          }),
        },
      }),
    ).run(["postgres", "usage", "db_1"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(
      blocks(result.presented).find((block) => block.kind === "fields"),
    ).toMatchObject({
      rows: expect.arrayContaining([
        { label: "operations", value: "0 ops" },
        { label: "storage", value: "0 GiB" },
      ]),
    });
    expect(result.presented?.presentation.stdout).toContain("operations\t0");
  });

  it("carries absent metrics as null in json mode", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases/{databaseId}/usage": () => ({ data: {} }),
        },
      }),
    ).run(["postgres", "usage", "db_1", "--json"], { cwd: await pinnedCwd() });

    expect(result.exitCode).toBe(0);
    // An unreported value is left out of the JSON a script reads, so a
    // script tells "not reported" from zero by the field's absence.
    const printed = printedResult(result.stdout);
    expect(printed).toMatchObject({
      period: {},
      metrics: { operations: {}, storage: {} },
    });
    expect(printed).not.toHaveProperty("generatedAt");
    expect(printed.period).toEqual({});
    expect(printed.metrics.operations).toEqual({});
    expect(printed.metrics.storage).toEqual({});
  });

  it("requires credentials", async () => {
    const result = await makeCli(postgresClient(), false).run([
      "postgres",
      "usage",
      "db_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

const RESTORED = { ...DB_ONE, status: "recovering" };

describe("prisma postgres backup restore", () => {
  it("restores the database and points at the show command", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      postgresClient({
        calls,
        routes: {
          "POST /v1/databases/{targetDatabaseId}/restore": () => ({
            data: { data: RESTORED },
          }),
        },
      }),
    ).run(
      [
        "postgres",
        "backup",
        "restore",
        "db_1",
        "--backup",
        "bkp_1",
        "--confirm",
        "db_1",
      ],
      { cwd: await pinnedCwd(), isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls.find(
        (call) => call.path === "/v1/databases/{targetDatabaseId}/restore",
      )?.init.body,
    ).toEqual({
      source: { type: "backup", databaseId: "db_1", backupId: "bkp_1" },
    });
    expect(blocks(result.presented)).toEqual([
      {
        kind: "summary",
        status: "ok",
        text: "Restoring database from backup.",
      },
      {
        kind: "fields",
        rows: [
          { label: "project", value: "Billing" },
          { label: "database", value: "acme-production" },
          { label: "id", value: "db_1" },
          { label: "backup", value: "bkp_1" },
        ],
      },
      {
        kind: "list",
        items: [
          'The restore is running; the database status is "recovering" until it completes.',
          "An in-place restore closes open connections. You can reconnect with the same connection strings when the restore finishes.",
        ],
      },
    ]);
    expect(result.presented?.presentation.next).toEqual([
      {
        kind: "run-command",
        label: "prisma postgres show db_1",
        command: "prisma postgres show db_1",
      },
    ]);
  });

  it("shows the source database when it differs from the target", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/databases/{targetDatabaseId}/restore": () => ({
            data: { data: RESTORED },
          }),
        },
      }),
    ).run(
      [
        "postgres",
        "backup",
        "restore",
        "db_1",
        "--backup",
        "bkp_1",
        "--source-database",
        "db_2",
        "--confirm",
        "db_1",
      ],
      { cwd: await pinnedCwd(), isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(result.presented?.data).toMatchObject({
      source: { databaseId: "db_2", backupId: "bkp_1" },
    });
    expect(
      blocks(result.presented).find((block) => block.kind === "fields"),
    ).toMatchObject({
      rows: [
        { label: "project", value: "Billing" },
        { label: "database", value: "acme-production" },
        { label: "id", value: "db_1" },
        { label: "backup", value: "bkp_1" },
        { label: "source", value: "db_2" },
      ],
    });
  });

  it("requires --backup", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "backup", "restore", "db_1", "--confirm", "db_1", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.BACKUP_ID_REQUIRED",
        summary: "Backup id required",
        why: "Database restore needs the backup to restore from.",
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Pass --backup <backup-id> from prisma postgres backup list <database>.",
          },
          {
            kind: "run-command",
            command: "prisma postgres backup list <database>",
          },
        ],
      },
    });
  });

  it("refuses to restore without consent in a non-interactive run", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "backup", "restore", "db_1", "--backup", "bkp_1", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
  });

  it("refuses to restore when --yes stands in for consent", async () => {
    const result = await makeCli(postgresClient()).run(
      [
        "postgres",
        "backup",
        "restore",
        "db_1",
        "--backup",
        "bkp_1",
        "--yes",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
  });

  it("restores when the typed answer is the target database id", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/databases/{targetDatabaseId}/restore": () => ({
            data: { data: RESTORED },
          }),
        },
      }),
    ).run(["postgres", "backup", "restore", "db_1", "--backup", "bkp_1"], {
      cwd: await pinnedCwd(),
      answers: ["db_1"],
      isTty: { stdin: true, stdout: true },
    });

    expect(result.exitCode).toBe(0);
  });

  it("fails when the typed answer is not the target database id", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "backup", "restore", "db_1", "--backup", "bkp_1", "--json"],
      {
        cwd: await pinnedCwd(),
        answers: ["db_2"],
        isTty: { stdin: true, stdout: true },
      },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.PROMPT_INVALID" },
    });
  });

  it("maps a 409 to POSTGRES.RESTORE_CONFLICT", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/databases/{targetDatabaseId}/restore": () =>
            apiFailure(409),
        },
      }),
    ).run(
      [
        "postgres",
        "backup",
        "restore",
        "db_1",
        "--backup",
        "bkp_1",
        "--confirm",
        "db_1",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.RESTORE_CONFLICT",
        summary: "Database cannot be restored right now",
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Wait for the database to become ready, then retry the restore.",
          },
          { kind: "run-command", command: "prisma postgres show db_1" },
        ],
      },
    });
  });

  it("maps a 404 to POSTGRES.BACKUP_NOT_FOUND", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/databases/{targetDatabaseId}/restore": () =>
            apiFailure(404),
        },
      }),
    ).run(
      [
        "postgres",
        "backup",
        "restore",
        "db_1",
        "--backup",
        "bkp_1",
        "--confirm",
        "db_1",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.BACKUP_NOT_FOUND",
        summary: "Database backup not found",
        nextActions: [
          {
            kind: "user-choice",
            label: "Pass a backup id from prisma postgres backup list db_1.",
          },
          {
            kind: "run-command",
            command: "prisma postgres backup list db_1",
          },
        ],
      },
    });
  });

  it("returns the restore result in json mode", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/databases/{targetDatabaseId}/restore": () => ({
            data: { data: RESTORED },
          }),
        },
      }),
    ).run(
      [
        "postgres",
        "backup",
        "restore",
        "db_1",
        "--backup",
        "bkp_1",
        "--confirm",
        "db_1",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "postgres.backup.restore",
      result: {
        project: { id: "proj_1", name: "Billing" },
        database: { id: "db_1", status: "recovering" },
        restoredFrom: { database: { id: "db_1" }, backup: { id: "bkp_1" } },
      },
      nextActions: [
        {
          kind: "run-command",
          command: "prisma postgres show db_1",
        },
      ],
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(postgresClient(), false).run([
      "postgres",
      "backup",
      "restore",
      "db_1",
      "--backup",
      "bkp_1",
      "--confirm",
      "db_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("prisma postgres delete", () => {
  it("reports a refused deletion as a failure to delete", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "DELETE /v1/databases/{databaseId}": () => apiFailure(500),
        },
      }),
    ).run(["postgres", "delete", "db_1", "--confirm", "db_1", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { summary: "Failed to delete database" },
    });
  });

  it("deletes the database", async () => {
    const calls: Call[] = [];
    const result = await makeCli(postgresClient({ calls })).run(
      ["postgres", "delete", "db_1", "--confirm", "db_1"],
      { cwd: await pinnedCwd(), isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls.some(
        (call) =>
          call.method === "DELETE" &&
          call.path === "/v1/databases/{databaseId}",
      ),
    ).toBe(true);
    expect(blocks(result.presented)).toEqual([
      { kind: "summary", status: "ok", text: "Deleting database." },
      {
        kind: "fields",
        rows: [
          { label: "project", value: "Billing" },
          { label: "database", value: "acme-production" },
          { label: "id", value: "db_1" },
        ],
      },
      {
        kind: "list",
        items: ["Database and its connection metadata were deleted."],
      },
    ]);
  });

  it("refuses to delete without consent in a non-interactive run", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "delete", "db_1", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
  });

  it("refuses to delete when --yes stands in for consent", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "delete", "db_1", "--yes", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
  });

  it("deletes when the typed answer is the database id", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "delete", "db_1"],
      {
        cwd: await pinnedCwd(),
        answers: ["db_1"],
        isTty: { stdin: true, stdout: true },
      },
    );

    expect(result.exitCode).toBe(0);
  });

  it("fails when the typed answer is not the database id", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "delete", "db_1", "--json"],
      {
        cwd: await pinnedCwd(),
        answers: ["nope"],
        isTty: { stdin: true, stdout: true },
      },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.PROMPT_INVALID" },
    });
  });

  it("maps an unknown database to POSTGRES.NOT_FOUND", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "delete", "nope", "--confirm", "nope", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "POSTGRES.NOT_FOUND" },
    });
  });

  it("maps duplicate names to POSTGRES.AMBIGUOUS", async () => {
    const result = await makeCli(
      postgresClient({
        databases: [DB_ONE, { ...DB_TWO, name: "acme-production" }],
      }),
    ).run(
      [
        "postgres",
        "delete",
        "acme-production",
        "--confirm",
        "acme-production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "POSTGRES.AMBIGUOUS" },
    });
  });

  it("returns the pre-deletion summary in json mode", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "delete", "db_1", "--confirm", "db_1", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "postgres.delete",
      result: {
        project: { id: "proj_1", name: "Billing" },
        database: { id: "db_1" },
      },
      nextActions: [],
    });
    // A delete names what it deleted, and nothing more.
    expect(printedResult(result.stdout).database).toEqual({
      id: "db_1",
      name: "acme-production",
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(postgresClient(), false).run([
      "postgres",
      "delete",
      "db_1",
      "--confirm",
      "db_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

const GENERATED_CONNECTION_NAME = /^cli-\d{17}-[0-9a-f]{4}$/;

const BACKUP_BODY = {
  data: [
    {
      id: "bkp_1",
      backupType: "automatic",
      status: "available",
      size: 2048,
      createdAt: "2026-06-01T00:00:00.000Z",
    },
    { id: "bkp_2" },
  ],
  meta: { backupRetentionDays: 7 },
  pagination: { hasMore: false },
};

const PITR_BODY = {
  data: {
    window: {
      oldest: "2026-06-01T00:00:00.000Z",
      newest: "2026-06-02T11:50:00.000Z",
    },
  },
  meta: { backupRetentionDays: 7, availableOnPlan: true },
};

describe("prisma postgres backup list", () => {
  it("lists the backups with sizes and retention", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases/{databaseId}/backups": () => ({
            data: BACKUP_BODY,
          }),
        },
      }),
    ).run(["postgres", "backup", "list", "db_1"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(
      blocks(result.presented).find((block) => block.kind === "fields"),
    ).toEqual({
      kind: "fields",
      rows: [
        { label: "database", value: "acme-production" },
        { label: "retention", value: "7 days" },
      ],
    });
    expect(
      blocks(result.presented).find((block) => block.kind === "table"),
    ).toEqual({
      kind: "table",
      columns: ["Id", "Type", "Status", "Size", "Created"],
      rows: [
        [
          "bkp_1",
          "automatic",
          "available",
          "2.0 KiB",
          "2026-06-01T00:00:00.000Z",
        ],
        ["bkp_2", "unknown", "unknown", "unknown", "unknown"],
      ],
    });
    // Every human affordance in the table above is absent here: 2048
    // rather than "2.0 KiB", which will not parse back, and empty
    // fields rather than "unknown", which a consumer cannot tell from a
    // backup whose type really is that word.
    expect(result.presented?.presentation.stdout).toEqual([
      "bkp_1\tautomatic\tavailable\t2048\t2026-06-01T00:00:00.000Z",
      "bkp_2\t\t\t\t",
    ]);
  });

  it("renders an empty-state list block", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases/{databaseId}/backups": () => ({
            data: { data: [], meta: {}, pagination: { hasMore: false } },
          }),
        },
      }),
    ).run(["postgres", "backup", "list", "db_1"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(blocks(result.presented)).toContainEqual({
      kind: "summary",
      status: "info",
      text: "No backups found.",
    });
  });

  it("shows the point-in-time recovery window beside the backups", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases/{databaseId}/backups": () => ({
            data: BACKUP_BODY,
          }),
          "GET /v1/databases/{databaseId}/backups/pitr": () => ({
            data: PITR_BODY,
          }),
        },
      }),
    ).run(["postgres", "backup", "list", "db_1"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(
      blocks(result.presented).find((block) => block.kind === "fields"),
    ).toEqual({
      kind: "fields",
      rows: [
        { label: "database", value: "acme-production" },
        { label: "retention", value: "7 days" },
        {
          label: "point-in-time recovery",
          value: "2026-06-01T00:00:00.000Z to 2026-06-02T11:50:00.000Z",
        },
      ],
    });
    const guidance = blocks(result.presented).find(
      (block) => block.kind === "list",
    ) as { items: string[] } | undefined;
    expect(guidance?.items[0]).toContain(
      "A point-in-time restore creates a new database",
    );
    expect(guidance?.items.join("\n")).toContain(
      "prisma postgres pitr restore db_1 --to <time> --name <name>",
    );
  });

  it("points a plan without daily backups at point-in-time recovery", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases/{databaseId}/backups": () => ({
            data: {
              data: [],
              meta: { backupRetentionDays: 0 },
              pagination: { hasMore: false },
            },
          }),
          "GET /v1/databases/{databaseId}/backups/pitr": () => ({
            data: {
              ...PITR_BODY,
              meta: { backupRetentionDays: 0, availableOnPlan: true },
            },
          }),
        },
      }),
    ).run(["postgres", "backup", "list", "db_1"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    const guidance = blocks(result.presented).find(
      (block) => block.kind === "list",
    ) as { items: string[] } | undefined;
    expect(guidance?.items[0]).toContain(
      "No daily backups does not mean nothing can be restored",
    );
    expect(guidance?.items.at(-1)).toContain(
      "https://www.prisma.io/docs/postgres/database/point-in-time-recovery",
    );
  });

  it("says when the point-in-time recovery window has not opened yet", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases/{databaseId}/backups": () => ({
            data: { data: [], meta: {}, pagination: { hasMore: false } },
          }),
          "GET /v1/databases/{databaseId}/backups/pitr": () => ({
            data: { ...PITR_BODY, data: { window: null } },
          }),
        },
      }),
    ).run(["postgres", "backup", "list", "db_1", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    expect(result.envelope).toMatchObject({
      ok: true,
      result: { pointInTimeRecovery: { availableOnPlan: true } },
    });
    // The printed result leaves the absent window out rather than
    // writing null, and matches the command's schema.
    expect(printedResult(result.stdout).pointInTimeRecovery).toEqual({
      availableOnPlan: true,
    });
  });

  it("does not point at a window that has not opened yet", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases/{databaseId}/backups": () => ({
            data: { data: [], meta: {}, pagination: { hasMore: false } },
          }),
          "GET /v1/databases/{databaseId}/backups/pitr": () => ({
            data: { ...PITR_BODY, data: { window: null } },
          }),
        },
      }),
    ).run(["postgres", "backup", "list", "db_1"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    const items =
      (
        blocks(result.presented).find((block) => block.kind === "list") as
          | { items: string[] }
          | undefined
      )?.items ?? [];
    expect(items[0]).toContain(
      "If this database supports point-in-time recovery, its window opens",
    );
    expect(items.join("\n")).not.toContain("window above");
    expect(items.join("\n")).toContain("creates a new database");
  });

  it("still lists backups when the window cannot be read", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases/{databaseId}/backups": () => ({
            data: BACKUP_BODY,
          }),
          "GET /v1/databases/{databaseId}/backups/pitr": () => apiFailure(500),
        },
      }),
    ).run(["postgres", "backup", "list", "db_1"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(
      blocks(result.presented).some((block) => block.kind === "table"),
    ).toBe(true);
    expect(
      blocks(result.presented).find((block) => block.kind === "fields"),
    ).toMatchObject({
      rows: expect.arrayContaining([
        {
          label: "point-in-time recovery",
          value: "unknown; the window could not be read",
        },
      ]),
    });
  });

  it("gives no point-in-time recovery guidance when the plan has none", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases/{databaseId}/backups": () => ({
            data: { data: [], meta: {}, pagination: { hasMore: false } },
          }),
          "GET /v1/databases/{databaseId}/backups/pitr": () => ({
            data: {
              data: { window: null },
              meta: { backupRetentionDays: 0, availableOnPlan: false },
            },
          }),
        },
      }),
    ).run(["postgres", "backup", "list", "db_1"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(
      blocks(result.presented).find((block) => block.kind === "fields"),
    ).toEqual({
      kind: "fields",
      rows: [
        { label: "database", value: "acme-production" },
        { label: "point-in-time recovery", value: "not included in this plan" },
      ],
    });
    expect(
      blocks(result.presented).some((block) => block.kind === "list"),
    ).toBe(false);
  });

  it("says when more backups exist", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      postgresClient({
        calls,
        routes: {
          "GET /v1/databases/{databaseId}/backups": () => ({
            data: { ...BACKUP_BODY, pagination: { hasMore: true } },
          }),
        },
      }),
    ).run(["postgres", "backup", "list", "db_1", "--limit", "50"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(
      calls.find((call) => call.path === "/v1/databases/{databaseId}/backups")
        ?.init.params?.query,
    ).toEqual({ limit: 50 });
    expect(blocks(result.presented)).toContainEqual({
      kind: "list",
      items: ["More backups exist; raise --limit to see them."],
    });
  });

  it.each(["0", "101", "abc"])("rejects --limit %s", async (limit) => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "backup", "list", "db_1", "--limit", limit, "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.BACKUP_LIMIT_INVALID",
        summary: "Invalid backup limit",
        why: "--limit must be an integer between 1 and 100.",
        nextActions: [
          { kind: "user-choice", label: "Pass a --limit between 1 and 100." },
          {
            kind: "run-command",
            command: "prisma postgres backup list <database> --limit 50",
          },
        ],
      },
    });
  });

  it("maps a 422 to POSTGRES.BACKUPS_UNSUPPORTED", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases/{databaseId}/backups": () => apiFailure(422),
        },
      }),
    ).run(["postgres", "backup", "list", "db_1", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.BACKUPS_UNSUPPORTED",
        summary: "Backups are not available for this database",
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Use your own backup tooling for externally managed databases.",
          },
        ],
      },
    });
  });

  it("serializes the legacy backup-list envelope in json mode", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "GET /v1/databases/{databaseId}/backups": () => ({
            data: BACKUP_BODY,
          }),
          "GET /v1/databases/{databaseId}/backups/pitr": () => ({
            data: PITR_BODY,
          }),
        },
      }),
    ).run(["postgres", "backup", "list", "db_1", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "postgres.backup.list",
      result: {
        context: {
          project: { id: "proj_1", name: "Billing" },
          database: { id: "db_1", name: "acme-production" },
        },
        items: [{ id: "bkp_1" }, { id: "bkp_2" }],
        count: 2,
        retentionDays: 7,
        hasMore: false,
        pointInTimeRecovery: {
          availableOnPlan: true,
          window: {
            oldest: "2026-06-01T00:00:00.000Z",
            newest: "2026-06-02T11:50:00.000Z",
          },
        },
      },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(postgresClient(), false).run([
      "postgres",
      "backup",
      "list",
      "db_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("prisma postgres connection list", () => {
  it("lists the connection metadata", async () => {
    const result = await makeCli(
      postgresClient({
        connections: [
          {
            id: "conn_1",
            name: "primary",
            databaseId: "db_1",
            createdAt: "2026-06-01T00:00:00.000Z",
          },
          { id: "conn_2" },
          {
            id: "conn_3",
            name: "web",
            createdAt: "2026-06-02T00:00:00.000Z",
            service: { id: "svc_1", name: "web" },
            variables: [{ key: "DATABASE_URL", endpoint: "direct" }],
          },
        ],
      }),
    ).run(["postgres", "connection", "list", "db_1"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(
      blocks(result.presented).find((block) => block.kind === "table"),
    ).toEqual({
      kind: "table",
      columns: ["Name", "Id", "Created", "Service"],
      rows: [
        ["primary", "conn_1", "2026-06-01T00:00:00.000Z", "—"],
        ["conn_2", "conn_2", "unknown", "—"],
        ["web", "conn_3", "2026-06-02T00:00:00.000Z", "web (DATABASE_URL)"],
      ],
    });
    expect(result.presented?.presentation.stdout).toEqual([
      "primary\tconn_1\t2026-06-01T00:00:00.000Z\t\t",
      "conn_2\tconn_2\t\t\t",
      "web\tconn_3\t2026-06-02T00:00:00.000Z\tweb\tDATABASE_URL",
    ]);
  });

  it("renders an empty-state list block", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "connection", "list", "db_1"],
      { cwd: await pinnedCwd(), isTty: { stdout: true } },
    );

    expect(blocks(result.presented)).toContainEqual({
      kind: "summary",
      status: "info",
      text: "No database connections found.",
    });
  });

  it("maps an unknown database to POSTGRES.NOT_FOUND", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "connection", "list", "nope", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "POSTGRES.NOT_FOUND" },
    });
  });

  it("serializes the legacy connection-list envelope in json mode", async () => {
    const result = await makeCli(
      postgresClient({
        connections: [{ id: "conn_1", name: "primary", databaseId: "db_1" }],
      }),
    ).run(["postgres", "connection", "list", "db_1", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "postgres.connection.list",
      result: {
        context: {
          project: { id: "proj_1", name: "Billing" },
          database: { id: "db_1", name: "acme-production" },
        },
        items: [{ name: "primary", id: "conn_1" }],
        count: 1,
      },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(postgresClient(), false).run([
      "postgres",
      "connection",
      "list",
      "db_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

const CREATED_CONNECTION = {
  id: "conn_new",
  name: "readonly",
  databaseId: "db_1",
  endpoints: { pooled: { connectionString: "postgres://pooled/db" } },
};

describe("prisma postgres connection create", () => {
  it("names the connection after the CLI when --name is omitted", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      postgresClient({
        calls,
        routes: {
          "POST /v1/databases/{databaseId}/connections": () => ({
            data: { data: CREATED_CONNECTION },
          }),
        },
      }),
    ).run(["postgres", "connection", "create", "db_1"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    const body = calls.find(
      (call) => call.path === "/v1/databases/{databaseId}/connections",
    )?.init.body as { name: string };
    expect(body.name).toMatch(GENERATED_CONNECTION_NAME);
    expect(result.presented?.presentation.stdout).toEqual([
      "postgres://pooled/db",
    ]);
    expect(blocks(result.presented)[0]).toEqual({
      kind: "summary",
      status: "ok",
      text: 'Added a connection to "acme-production" in Billing / main.',
    });
    expect(
      blocks(result.presented).find((block) => block.kind === "fields"),
    ).toEqual({
      kind: "fields",
      rows: [
        {
          label: "connection URL",
          value: "postgres://pooled/db",
        },
      ],
    });
  });

  it("uses an explicit --name", async () => {
    const calls: Call[] = [];
    await makeCli(
      postgresClient({
        calls,
        routes: {
          "POST /v1/databases/{databaseId}/connections": () => ({
            data: { data: CREATED_CONNECTION },
          }),
        },
      }),
    ).run(["postgres", "connection", "create", "db_1", "--name", "readonly"], {
      cwd: await pinnedCwd(),
    });

    expect(
      calls.find(
        (call) => call.path === "/v1/databases/{databaseId}/connections",
      )?.init.body,
    ).toEqual({ name: "readonly" });
  });

  it("maps a create response without a connection string", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/databases/{databaseId}/connections": () => ({
            data: { data: { id: "conn_new", name: "readonly" } },
          }),
        },
      }),
    ).run(["postgres", "connection", "create", "db_1", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.CONNECTION_STRING_MISSING",
        summary: "Created connection did not return a connection string",
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Create another database connection and store the returned URL immediately.",
          },
          {
            kind: "run-command",
            command: "prisma postgres connection create db_1",
          },
        ],
      },
    });
  });

  it("carries the connection string in the json envelope", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/databases/{databaseId}/connections": () => ({
            data: { data: CREATED_CONNECTION },
          }),
        },
      }),
    ).run(["postgres", "connection", "create", "db_1", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "postgres.connection.create",
      result: {
        database: { id: "db_1" },
        connection: { id: "conn_new", name: "readonly" },
        connectionString: "postgres://pooled/db",
      },
    });
  });

  it("shows the direct URL beside the pooled one, and keeps stdout to the pooled one", async () => {
    const connection = {
      ...CREATED_CONNECTION,
      endpoints: {
        pooled: { connectionString: "postgres://pooled.db.prisma.io/db" },
        direct: { connectionString: "postgres://db.prisma.io/db" },
      },
    };
    const cwd = await pinnedCwd();
    const run = (argv: string[]) =>
      makeCli(
        postgresClient({
          routes: {
            "POST /v1/databases/{databaseId}/connections": () => ({
              data: { data: connection },
            }),
          },
        }),
      ).run(["postgres", "connection", "create", "db_1", ...argv], {
        cwd,
        isTty: { stdout: true },
      });

    const human = await run([]);
    expect(human.presented?.presentation.stdout).toEqual([
      "postgres://pooled.db.prisma.io/db",
    ]);
    expect(
      blocks(human.presented).find((block) => block.kind === "fields"),
    ).toEqual({
      kind: "fields",
      rows: [
        { label: "connection URL", value: "postgres://pooled.db.prisma.io/db" },
        { label: "direct connection URL", value: "postgres://db.prisma.io/db" },
      ],
    });

    const json = await run(["--json"]);
    expect(json.envelope).toMatchObject({
      ok: true,
      result: {
        connectionString: "postgres://pooled.db.prisma.io/db",
        directConnectionString: "postgres://db.prisma.io/db",
      },
    });
  });

  it("leaves out the direct URL when the API returns only one", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/databases/{databaseId}/connections": () => ({
            data: { data: CREATED_CONNECTION },
          }),
        },
      }),
    ).run(["postgres", "connection", "create", "db_1", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(printedResult(result.stdout)).not.toHaveProperty(
      "directConnectionString",
    );
  });

  it("requires credentials", async () => {
    const result = await makeCli(postgresClient(), false).run([
      "postgres",
      "connection",
      "create",
      "db_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

const ROTATED_CONNECTION = {
  id: "conn_1",
  name: "primary",
  databaseId: "db_1",
  database: { id: "db_1", name: "acme-production" },
  connectionString: "postgres://rotated/db",
};

describe("prisma postgres connection rotate", () => {
  it("rotates the credentials and prints the new URL", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/connections/{id}/rotate": () => ({
            data: { data: ROTATED_CONNECTION },
          }),
        },
      }),
    ).run(
      ["postgres", "connection", "rotate", "conn_1", "--confirm", "conn_1"],
      {
        cwd: await pinnedCwd(),
        isTty: { stdout: true },
      },
    );

    expect(result.exitCode).toBe(0);
    expect(result.presented?.presentation.stdout).toEqual([
      "postgres://rotated/db",
    ]);
    expect(blocks(result.presented)[0]).toEqual({
      kind: "summary",
      status: "ok",
      text: 'Rotated credentials for "acme-production". The previous credentials no longer work.',
    });
  });

  it("names the connection when the response has no database", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/connections/{id}/rotate": () => ({
            data: {
              data: {
                id: "conn_1",
                connectionString: "postgres://rotated/db",
              },
            },
          }),
        },
      }),
    ).run(
      ["postgres", "connection", "rotate", "conn_1", "--confirm", "conn_1"],
      {
        cwd: await pinnedCwd(),
        isTty: { stdout: true },
      },
    );

    expect(blocks(result.presented)[0]).toEqual({
      kind: "summary",
      status: "ok",
      text: "Rotated credentials for connection conn_1. The previous credentials no longer work.",
    });
  });

  it("rejects a blank connection id", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "connection", "rotate", "  ", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.CONNECTION_ID_REQUIRED",
        summary: "Connection id required",
        why: "Database connection rotation needs a connection id.",
        nextActions: [
          { kind: "user-choice", label: "Pass the connection id to rotate." },
          {
            kind: "run-command",
            command:
              "prisma postgres connection rotate <connection-id> --confirm <connection-id>",
          },
        ],
      },
    });
  });

  it("refuses to rotate without consent in a non-interactive run", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "connection", "rotate", "conn_1", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
  });

  it("refuses to rotate when --yes stands in for consent", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "connection", "rotate", "conn_1", "--yes", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
  });

  it("rotates when the typed answer is the connection id", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/connections/{id}/rotate": () => ({
            data: { data: ROTATED_CONNECTION },
          }),
        },
      }),
    ).run(["postgres", "connection", "rotate", "conn_1"], {
      cwd: await pinnedCwd(),
      answers: ["conn_1"],
      isTty: { stdin: true, stdout: true },
    });

    expect(result.exitCode).toBe(0);
  });

  it("fails when the typed answer is not the connection id", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "connection", "rotate", "conn_1", "--json"],
      {
        cwd: await pinnedCwd(),
        answers: ["nope"],
        isTty: { stdin: true, stdout: true },
      },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.PROMPT_INVALID" },
    });
  });

  it("maps a rotate response without a connection string", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/connections/{id}/rotate": () => ({
            data: { data: { id: "conn_1" } },
          }),
        },
      }),
    ).run(
      [
        "postgres",
        "connection",
        "rotate",
        "conn_1",
        "--confirm",
        "conn_1",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.CONNECTION_STRING_MISSING",
        summary: "Rotated connection did not return a connection string",
        why: "Rotated connection strings are one-time-view secrets, but the Management API did not include one in this rotate response.",
      },
    });
  });

  it("reports an unknown connection as POSTGRES.API_ERROR", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/connections/{id}/rotate": () =>
            apiFailure(404, {
              error: { code: "notFound", message: "Connection not found." },
            }),
        },
      }),
    ).run(
      [
        "postgres",
        "connection",
        "rotate",
        "conn_1",
        "--confirm",
        "conn_1",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.API_ERROR",
        summary: "Failed to rotate database connection",
        why: "Connection not found.",
        meta: { status: 404, apiCode: "notFound" },
      },
    });
  });

  it("returns the rotate result unchanged in json mode", async () => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/connections/{id}/rotate": () => ({
            data: { data: ROTATED_CONNECTION },
          }),
        },
      }),
    ).run(
      [
        "postgres",
        "connection",
        "rotate",
        "conn_1",
        "--confirm",
        "conn_1",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "postgres.connection.rotate",
      result: {
        connection: { id: "conn_1", name: "primary" },
        database: { id: "db_1", name: "acme-production" },
        connectionString: "postgres://rotated/db",
      },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(postgresClient(), false).run([
      "postgres",
      "connection",
      "rotate",
      "conn_1",
      "--confirm",
      "conn_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("prisma postgres connection delete", () => {
  it("deletes the connection", async () => {
    const calls: Call[] = [];
    const result = await makeCli(postgresClient({ calls })).run(
      ["postgres", "connection", "delete", "conn_1", "--confirm", "conn_1"],
      { cwd: await pinnedCwd(), isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls.some(
        (call) =>
          call.method === "DELETE" && call.path === "/v1/connections/{id}",
      ),
    ).toBe(true);
    expect(blocks(result.presented)).toEqual([
      { kind: "summary", status: "ok", text: "Deleting database connection." },
      {
        kind: "fields",
        rows: [{ label: "connection", value: "conn_1" }],
      },
      {
        kind: "list",
        items: [
          "The connection metadata was deleted. Existing one-time secrets were not shown.",
        ],
      },
    ]);
  });

  it("rejects a blank connection id", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "connection", "delete", "  ", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.CONNECTION_ID_REQUIRED",
        summary: "Connection id required",
        why: "Database connection deletion needs a connection id.",
        nextActions: [
          { kind: "user-choice", label: "Pass the connection id to delete." },
          {
            kind: "run-command",
            command:
              "prisma postgres connection delete <connection-id> --confirm <connection-id>",
          },
        ],
      },
    });
  });

  it("refuses to delete without consent in a non-interactive run", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "connection", "delete", "conn_1", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
  });

  it("refuses to delete when --yes stands in for consent", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "connection", "delete", "conn_1", "--yes", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
  });

  it("deletes when the typed answer is the connection id", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "connection", "delete", "conn_1"],
      {
        cwd: await pinnedCwd(),
        answers: ["conn_1"],
        isTty: { stdin: true, stdout: true },
      },
    );

    expect(result.exitCode).toBe(0);
  });

  it("fails when the typed answer is not the connection id", async () => {
    const result = await makeCli(postgresClient()).run(
      ["postgres", "connection", "delete", "conn_1", "--json"],
      {
        cwd: await pinnedCwd(),
        answers: ["nope"],
        isTty: { stdin: true, stdout: true },
      },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.PROMPT_INVALID" },
    });
  });

  it("returns the deleted connection in json mode", async () => {
    const result = await makeCli(postgresClient()).run(
      [
        "postgres",
        "connection",
        "delete",
        "conn_1",
        "--confirm",
        "conn_1",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "postgres.connection.delete",
      result: { connection: { id: "conn_1" } },
      nextActions: [],
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(postgresClient(), false).run([
      "postgres",
      "connection",
      "delete",
      "conn_1",
      "--confirm",
      "conn_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("postgres commands given an address", () => {
  const CATALOG_PREVIEW = {
    id: "db_catalog_pr42",
    name: "catalog",
    projectId: "proj_1",
    branchGitName: "pr-42",
    branchId: "br_pr42",
    logicalId: "shop.catalog",
    region: "us-east-1",
    status: "ready",
    isDefault: false,
  };
  const CATALOG_MAIN = {
    ...CATALOG_PREVIEW,
    id: "db_catalog_main",
    branchGitName: "main",
    branchId: "br_main",
  };
  const ADDRESSES: AddressFixture = {
    projects: [{ ...PROJECTS[0], logicalId: "shop" }],
    branches: {
      proj_1: [
        {
          id: "br_main",
          gitName: "main",
          isDefault: true,
          role: "production",
        },
        { id: "br_pr42", gitName: "pr-42", isDefault: false, role: "preview" },
      ],
    },
    databases: [CATALOG_MAIN, CATALOG_PREVIEW],
    services: [
      {
        id: "svc_api_main",
        name: "api",
        projectId: "proj_1",
        branchId: "br_main",
        logicalId: "shop.api",
      },
    ],
  };

  function addressClient(calls: Call[] = []) {
    const listing = (call: Call) => ({
      data: addressListing(ADDRESSES, call.path, call.init.params),
    });
    return postgresClient({
      calls,
      databases: [CATALOG_MAIN, CATALOG_PREVIEW],
      routes: {
        "GET /v1/projects": listing,
        "GET /v1/projects/{projectId}/branches": listing,
        "GET /v1/services": listing,
        "GET /v1/buckets": listing,
        "GET /v1/databases": (call) => {
          const query = call.init.params?.query ?? {};
          if (query.logicalId !== undefined) {
            return listing(call);
          }
          return {
            data: {
              data: [CATALOG_MAIN, CATALOG_PREVIEW].filter(
                (database) =>
                  query.branchGitName === undefined ||
                  database.branchGitName === query.branchGitName,
              ),
              pagination: { hasMore: false, nextCursor: null },
            },
          };
        },
      },
    });
  }

  it("deletes the database the address names, with the address as the consent token", async () => {
    const calls: Call[] = [];
    const result = await makeCli(addressClient(calls)).run(
      [
        "postgres",
        "delete",
        "@pr-42:shop.catalog",
        "--confirm",
        "@pr-42:shop.catalog",
        "--json",
      ],
      { cwd: await unpinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls.find(
        (call) =>
          call.path === "/v1/databases" &&
          call.init.params?.query?.branchGitName,
      )?.init.params?.query,
    ).toMatchObject({ projectId: "proj_1", branchGitName: "pr-42" });
    expect(
      calls
        .filter((call) => call.method === "DELETE")
        .map((call) => call.init.params?.path?.databaseId),
    ).toEqual(["db_catalog_pr42"]);
  });

  it("refuses the database id as consent when the subject was an address", async () => {
    const calls: Call[] = [];
    const result = await makeCli(addressClient(calls)).run(
      [
        "postgres",
        "delete",
        "@pr-42:shop.catalog",
        "--confirm",
        "db_catalog_pr42",
        "--json",
      ],
      { cwd: await unpinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "CLI.CONSENT_REQUIRED",
        why: expect.stringContaining(
          "database db_catalog_pr42 in environment pr-42 (branch pr-42)",
        ),
        meta: { consentToken: "@pr-42:shop.catalog" },
      },
    });
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("says production in the consent question, and trims the subject before reading it as an address", async () => {
    const calls: Call[] = [];
    const result = await makeCli(addressClient(calls)).run(
      ["postgres", "delete", " @shop.catalog ", "--json"],
      { cwd: await unpinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "CLI.CONSENT_REQUIRED",
        why: expect.stringContaining(
          "database db_catalog_main in production (branch main)",
        ),
        meta: { consentToken: "@shop.catalog" },
      },
    });
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("asks for the address, not the id, at the prompt", async () => {
    const result = await makeCli(addressClient()).run(
      ["postgres", "delete", "@shop.catalog"],
      {
        cwd: await unpinnedCwd(),
        answers: ["@shop.catalog"],
        isTty: { stdin: true, stdout: true },
      },
    );

    expect(result.exitCode).toBe(0);
  });

  it("shows the database on the default branch when the address names no environment", async () => {
    const result = await makeCli(addressClient()).run(
      ["postgres", "show", "@shop.catalog", "--json"],
      { cwd: await unpinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    printedResult(result.stdout);
    expect(result.envelope).toMatchObject({
      ok: true,
      result: {
        project: { id: "proj_1" },
        database: { id: "db_catalog_main" },
      },
    });
  });

  it("refuses --project or --branch alongside an address", async () => {
    for (const flags of [
      ["--project", "proj_1"],
      ["--branch", "pr-42"],
    ]) {
      const calls: Call[] = [];
      // biome-ignore lint/performance/noAwaitInLoops: each run is its own case.
      const result = await makeCli(addressClient(calls)).run(
        ["postgres", "show", "@shop.catalog", ...flags, "--json"],
        { cwd: await pinnedCwd() },
      );

      expect(result.exitCode).toBe(2);
      expect(result.envelope).toMatchObject({
        ok: false,
        error: { code: "ADDRESS.CONFLICTING_FLAGS" },
      });
      expect(calls).toEqual([]);
    }
  });

  it("names the right command group when the address is a service", async () => {
    const result = await makeCli(addressClient()).run(
      ["postgres", "show", "@shop.api", "--json"],
      { cwd: await unpinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "ADDRESS.WRONG_KIND",
        meta: { expected: "database", actual: "service" },
      },
    });
  });
});

describe("the direct connection URL", () => {
  const POOLED = "postgres://pooled.db.prisma.io/db";
  const DIRECT = "postgres://db.prisma.io/db";
  const BOTH = {
    pooled: { connectionString: POOLED },
    direct: { connectionString: DIRECT },
  };

  const commands = [
    {
      name: "postgres create",
      argv: ["postgres", "create", "my-db"],
      route: "POST /v1/databases",
      body: (endpoints: object) => ({
        ...CREATED_DATABASE,
        connections: [
          {
            ...CREATED_DATABASE.connections[0],
            connectionString: undefined,
            endpoints,
          },
        ],
      }),
    },
    {
      name: "connection rotate",
      argv: [
        "postgres",
        "connection",
        "rotate",
        "conn_1",
        "--confirm",
        "conn_1",
      ],
      route: "POST /v1/connections/{id}/rotate",
      body: (endpoints: object) => ({
        ...ROTATED_CONNECTION,
        connectionString: undefined,
        endpoints,
      }),
    },
  ];

  it.each(commands)("$name gives the direct URL in --json", async (command) => {
    const result = await makeCli(
      postgresClient({
        routes: {
          [command.route]: () => ({ data: { data: command.body(BOTH) } }),
        },
      }),
    ).run([...command.argv, "--json"], { cwd: await pinnedCwd() });

    expect(result.exitCode).toBe(0);
    expect(printedResult(result.stdout)).toMatchObject({
      connectionString: POOLED,
      directConnectionString: DIRECT,
    });
  });

  it.each([
    ["equals the pooled one", BOTH.pooled, { connectionString: POOLED }],
    ["comes with no pooled one", undefined, BOTH.direct],
    [
      "comes beside a top-level URL and no pooled one",
      undefined,
      BOTH.direct,
      { connectionString: "postgres://legacy.db.prisma.io/db" },
    ],
  ])("is left out when it %s", async (_, pooled, direct, topLevel?: object) => {
    const result = await makeCli(
      postgresClient({
        routes: {
          "POST /v1/databases/{databaseId}/connections": () => ({
            data: {
              data: {
                ...CREATED_CONNECTION,
                ...topLevel,
                endpoints: { pooled, direct },
              },
            },
          }),
        },
      }),
    ).run(["postgres", "connection", "create", "db_1", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    expect(printedResult(result.stdout)).not.toHaveProperty(
      "directConnectionString",
    );
  });
});

describe("prisma postgres pitr show", () => {
  const WINDOW = {
    oldest: "2026-11-23T14:09:30.000Z",
    newest: "2026-11-30T14:04:30.000Z",
  };
  const windowRoute = (
    window: typeof WINDOW | null,
    meta: object = { backupRetentionDays: 7, availableOnPlan: true },
  ) => ({
    "GET /v1/databases/{databaseId}/backups/pitr": () => ({
      data: { data: { window }, meta },
    }),
  });

  it("shows the window, prints its two times on stdout, and suggests the restore", async () => {
    const result = await makeCli(
      postgresClient({ routes: windowRoute(WINDOW) }),
    ).run(["postgres", "pitr", "show", "db_1"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(result.presented?.presentation.stdout).toEqual([
      `${WINDOW.oldest}\t${WINDOW.newest}`,
    ]);
    expect(blocks(result.presented)).toEqual([
      {
        kind: "summary",
        status: "info",
        text: "The database's data can be restored to any time in this window.",
      },
      {
        kind: "fields",
        rows: [
          { label: "database", value: "acme-production" },
          { label: "oldest", value: WINDOW.oldest },
          { label: "newest", value: WINDOW.newest },
        ],
      },
    ]);
  });

  it("reports the window under pointInTimeRecovery in --json", async () => {
    const result = await makeCli(
      postgresClient({ routes: windowRoute(WINDOW) }),
    ).run(["postgres", "pitr", "show", "db_1", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    expect(printedResult(result.stdout)).toEqual({
      project: { id: "proj_1", name: "Billing" },
      database: {
        id: "db_1",
        name: "acme-production",
        branch: { name: "main" },
        region: "us-east-1",
        status: "ready",
        isDefault: true,
      },
      pointInTimeRecovery: { availableOnPlan: true, window: WINDOW },
    });
    expect(result.envelope).toMatchObject({
      nextActions: [
        {
          kind: "run-command",
          command: `prisma postgres pitr restore db_1 --to ${WINDOW.newest} --name <name>`,
        },
      ],
    });
  });

  it("says when the window has not opened yet, and leaves window out of --json", async () => {
    const cwd = await pinnedCwd();
    const human = await makeCli(
      postgresClient({ routes: windowRoute(null) }),
    ).run(["postgres", "pitr", "show", "db_1"], {
      cwd,
      isTty: { stdout: true },
    });
    const json = await makeCli(
      postgresClient({ routes: windowRoute(null) }),
    ).run(["postgres", "pitr", "show", "db_1", "--json"], { cwd });

    expect(human.exitCode).toBe(0);
    expect(blocks(human.presented)[0]).toMatchObject({
      text: expect.stringContaining(
        "The database has no time to restore to yet.",
      ),
    });
    expect(human.presented?.presentation.stdout).toEqual([]);
    expect(printedResult(json.stdout).pointInTimeRecovery).toEqual({
      availableOnPlan: true,
    });
    expect(json.envelope).toMatchObject({ nextActions: [] });
  });

  it("says when the plan does not include point-in-time recovery", async () => {
    const result = await makeCli(
      postgresClient({
        routes: windowRoute(null, {
          backupRetentionDays: 0,
          availableOnPlan: false,
        }),
      }),
    ).run(["postgres", "pitr", "show", "db_1"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(blocks(result.presented)[0]).toMatchObject({
      text: "This workspace's plan does not include point-in-time recovery.",
    });
  });

  it("leaves availableOnPlan out when the API does not say", async () => {
    const result = await makeCli(
      postgresClient({ routes: windowRoute(WINDOW, {}) }),
    ).run(["postgres", "pitr", "show", "db_1", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    expect(printedResult(result.stdout).pointInTimeRecovery).toEqual({
      window: WINDOW,
    });
  });
});

describe("prisma postgres pitr restore", () => {
  /** A database read by id, as the API sends it: its Branch's id, and no
   *  git name. */
  const SOURCE: RawDatabase = {
    id: "db_1",
    name: "acme-preview",
    projectId: "proj_1",
    branchId: "br_pr42",
    region: "eu-central-1",
    status: "ready",
    isDefault: false,
  };
  const RESTORED_DATABASE = {
    ...CREATED_DATABASE,
    name: "acme-restored",
    branchId: "br_pr42",
    branchGitName: undefined,
    status: "provisioning",
    connections: [
      {
        ...CREATED_DATABASE.connections[0],
        connectionString: undefined,
        endpoints: {
          pooled: { connectionString: "postgres://pooled.db.prisma.io/db" },
          direct: { connectionString: "postgres://db.prisma.io/db" },
        },
      },
    ],
  };
  const restoreArgv = [
    "postgres",
    "pitr",
    "restore",
    "db_1",
    "--to",
    "2026-11-30T13:00:00+01:00",
    "--name",
    "acme-restored",
  ];

  function createBody(calls: readonly Call[]) {
    return calls.find(
      (call) => call.path === "/v1/databases" && call.method === "POST",
    )?.init.body;
  }

  it("restores into a new database on the source's Branch and region, with the time in UTC", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      postgresClient({
        calls,
        databases: [SOURCE],
        routes: {
          "POST /v1/databases": () => ({ data: { data: RESTORED_DATABASE } }),
        },
      }),
    ).run(restoreArgv, { cwd: await pinnedCwd(), isTty: { stdout: true } });

    expect(result.exitCode).toBe(0);
    expect(createBody(calls)).toEqual({
      projectId: "proj_1",
      name: "acme-restored",
      source: {
        type: "pitr",
        databaseId: "db_1",
        targetTime: "2026-11-30T12:00:00.000Z",
      },
      branchId: "br_pr42",
      region: "eu-central-1",
    });
    expect(result.presented?.presentation.stdout).toEqual([
      "postgres://pooled.db.prisma.io/db",
    ]);
    expect(blocks(result.presented)[0]).toEqual({
      kind: "summary",
      status: "ok",
      text: 'Restoring "acme-preview" as of 2026-11-30T12:00:00.000Z into new database "acme-restored" in Billing.',
    });
  });

  it("reports the new database, its URLs, and what it was restored from in --json", async () => {
    const result = await makeCli(
      postgresClient({
        databases: [SOURCE],
        routes: {
          "POST /v1/databases": () => ({ data: { data: RESTORED_DATABASE } }),
        },
      }),
    ).run([...restoreArgv, "--json"], { cwd: await pinnedCwd() });

    expect(result.exitCode).toBe(0);
    expect(printedResult(result.stdout)).toMatchObject({
      project: { id: "proj_1", name: "Billing" },
      database: { id: "db_new", name: "acme-restored", status: "provisioning" },
      connection: { id: "conn_new" },
      connectionString: "postgres://pooled.db.prisma.io/db",
      directConnectionString: "postgres://db.prisma.io/db",
      restoredFrom: {
        database: { id: "db_1", name: "acme-preview" },
        targetTime: "2026-11-30T12:00:00.000Z",
      },
    });
    expect(result.envelope).toMatchObject({
      nextActions: [
        { kind: "run-command", command: "prisma postgres show db_new" },
      ],
    });
  });

  it("names the Branch the source was looked up on when the source has no Branch id", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      postgresClient({
        calls,
        databases: [{ ...SOURCE, branchId: null }],
        routes: {
          "POST /v1/databases": () => ({ data: { data: CREATED_DATABASE } }),
        },
      }),
    ).run([...restoreArgv, "--branch", "pr-42"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(createBody(calls)).toMatchObject({ branchGitName: "pr-42" });
    expect(createBody(calls)).not.toHaveProperty("branchId");
  });

  it("names the Branch the API gave when the source has no Branch id", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      postgresClient({
        calls,
        databases: [{ ...SOURCE, branchId: null, branchGitName: "pr-42" }],
        routes: {
          "POST /v1/databases": () => ({ data: { data: CREATED_DATABASE } }),
        },
      }),
    ).run(restoreArgv, { cwd: await pinnedCwd(), isTty: { stdout: true } });

    expect(result.exitCode).toBe(0);
    expect(createBody(calls)).toMatchObject({ branchGitName: "pr-42" });
    expect(createBody(calls)).not.toHaveProperty("branchId");
  });

  // The API puts a database created with no Branch on the project's
  // default Branch, which serves production.
  it("refuses a source whose Branch is unknown before creating anything", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      postgresClient({
        calls,
        databases: [{ ...SOURCE, branchId: null }],
        routes: {
          "POST /v1/databases": () => ({ data: { data: CREATED_DATABASE } }),
        },
      }),
    ).run([...restoreArgv, "--json"], { cwd: await pinnedCwd() });

    expect(result.exitCode).not.toBe(0);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.RESTORE_BRANCH_UNKNOWN",
        summary: "The source database's Branch is unknown",
      },
    });
    expect(createBody(calls)).toBeUndefined();
  });

  it("passes on the API's reason when it refuses the time", async () => {
    const result = await makeCli(
      postgresClient({
        databases: [SOURCE],
        routes: {
          "POST /v1/databases": () =>
            apiFailure(400, {
              error: {
                code: "validationError",
                message: "The target time is outside the recovery window.",
              },
            }),
        },
      }),
    ).run([...restoreArgv, "--json"], { cwd: await pinnedCwd() });

    expect(result.exitCode).not.toBe(0);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.API_ERROR",
        why: expect.stringContaining(
          "The target time is outside the recovery window.",
        ),
      },
    });
  });

  it("refuses no --to before calling the API as POSTGRES.RESTORE_TIME_REQUIRED, and points at pitr show", async () => {
    const calls: Call[] = [];
    const result = await makeCli(postgresClient({ calls })).run(
      [
        "postgres",
        "pitr",
        "restore",
        "db_1",
        "--name",
        "acme-restored",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.RESTORE_TIME_REQUIRED",
        summary: "Restore time required",
        nextActions: [
          { kind: "user-choice" },
          { kind: "run-command", command: "prisma postgres pitr show db_1" },
        ],
      },
    });
    expect(calls).toEqual([]);
  });

  it.each([
    [
      "a time with no time zone",
      ["--to", "2026-11-30T12:00:00", "--name", "x"],
    ],
    ["something that is not a time", ["--to", "yesterdayZ", "--name", "x"]],
    [
      "a day that does not exist",
      ["--to", "2026-11-31T12:00:00Z", "--name", "x"],
    ],
  ])("refuses %s before calling the API, and points at pitr show", async (_, flags) => {
    const calls: Call[] = [];
    const result = await makeCli(postgresClient({ calls })).run(
      ["postgres", "pitr", "restore", "db_1", ...flags, "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.RESTORE_TIME_INVALID",
        summary: "Invalid restore time",
        nextActions: [
          { kind: "user-choice" },
          { kind: "run-command", command: "prisma postgres pitr show db_1" },
        ],
      },
    });
    expect(calls).toEqual([]);
  });

  it("refuses no name before calling the API, and gives the corrected command", async () => {
    const calls: Call[] = [];
    const result = await makeCli(postgresClient({ calls })).run(
      [
        "postgres",
        "pitr",
        "restore",
        "db_1",
        "--to",
        "2026-11-30T12:00:00Z",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "POSTGRES.NAME_REQUIRED",
        summary: "Name for the new database required",
        nextActions: [
          {
            kind: "run-command",
            command:
              "prisma postgres pitr restore db_1 --to 2026-11-30T12:00:00.000Z --name <name>",
          },
        ],
      },
    });
    expect(calls).toEqual([]);
  });
});

describe("parseTargetTime", () => {
  it.each([
    ["2026-11-30T12:00:00Z", "2026-11-30T12:00:00.000Z"],
    ["2026-11-30t12:00:00z", "2026-11-30T12:00:00.000Z"],
    ["2026-11-30 12:00:00Z", "2026-11-30T12:00:00.000Z"],
    ["2026-11-30T12:00Z", "2026-11-30T12:00:00.000Z"],
    ["2026-11-30T13:00:00+01:00", "2026-11-30T12:00:00.000Z"],
    ["2026-11-30T13:00:00+0100", "2026-11-30T12:00:00.000Z"],
    ["2026-11-30T06:30:00-05:30", "2026-11-30T12:00:00.000Z"],
    ["2026-12-01T00:30:00+01:00", "2026-11-30T23:30:00.000Z"],
    ["2026-11-30T12:00:00.123456Z", "2026-11-30T12:00:00.123Z"],
    ["2028-02-29T12:00:00Z", "2028-02-29T12:00:00.000Z"],
  ])("reads %s as %s", (value, utc) => {
    const parsed = parseTargetTime(value);
    expect(parsed.isOk() && parsed.value).toBe(utc);
  });

  it.each([
    ["no time zone", "2026-11-30T12:00:00"],
    ["no time", "2026-11-30Z"],
    ["a day past the month's end", "2026-11-31T12:00:00Z"],
    ["29 February outside a leap year", "2026-02-29T12:00:00Z"],
    ["a thirteenth month", "2026-13-01T12:00:00Z"],
    ["hour 24", "2026-11-30T24:00:00Z"],
    ["minute 60", "2026-11-30T12:60:00Z"],
    ["an offset past 23 hours", "2026-11-30T12:00:00+24:00"],
    ["a date in another format", "Mon, 30 Nov 2026 13:00:00 +0100"],
    ["text", "yesterdayZ"],
  ])("refuses %s", (_, value) => {
    const parsed = parseTargetTime(value);
    expect(parsed.isErr() && parsed.error).toBeInstanceOf(
      TargetTimeInvalidError,
    );
  });

  it("refuses no time as a missing time, not an invalid one", () => {
    const parsed = parseTargetTime("");
    expect(parsed.isErr() && parsed.error).toBeInstanceOf(
      TargetTimeMissingError,
    );
  });
});
