/**
 * `postgres connection create --service`, and `connection delete` and
 * `connection rotate` for a connection that a Service uses. The Management
 * API is a stand-in.
 */
import { createTestCli, mintTestJwt } from "@prisma/cli-engine/testing";
import { describe, expect, it } from "vitest";
import {
  type AddressFixture,
  addressListing,
} from "./helpers/fake-address-api";
import { printedResult } from "./helpers/printed-result";
import {
  fakeManagementClient,
  makeTempCwd,
  mountsFor,
  PROJECT,
  page,
  type Routes,
  readFlowRoutes,
  SERVICE,
  WORKSPACE,
} from "./service-testkit";

const SECRET = "postgres://user:secret@db.example.com/orders";

const DATABASE = {
  id: "db_1",
  name: "orders-db",
  projectId: PROJECT.id,
  branchGitName: "main",
  status: "ready",
};

const WEB = { ...SERVICE, name: "web" };

const CONNECTION = {
  id: "con_1",
  name: "web",
  createdAt: "2026-12-28T09:14:02.000Z",
  database: { id: DATABASE.id, name: DATABASE.name },
  service: { id: WEB.id, name: WEB.name },
  variables: [{ key: "DATABASE_URL", endpoint: "direct" }],
};

type Init = Parameters<Routes[string]>[0];

function apiError(status: number, error: Record<string, unknown>) {
  return { status, error: { error } };
}

function routes(overrides: Routes = {}): Routes {
  return readFlowRoutes({
    "GET /v1/apps": () => ({ data: page([WEB]) }),
    "GET /v1/databases": () => ({ data: page([DATABASE]) }),
    "GET /v1/databases/{databaseId}": () => ({ data: { data: DATABASE } }),
    "GET /v1/connections": () => ({ data: page([]) }),
    "GET /v1/connections/{id}": () => ({ data: { data: CONNECTION } }),
    "POST /v1/connections": () => ({
      data: {
        data: {
          ...CONNECTION,
          connectionString: SECRET,
          endpoints: { direct: { connectionString: SECRET } },
        },
      },
    }),
    ...overrides,
  });
}

async function run(
  argv: readonly string[],
  overrides: Routes = {},
  answers?: string[],
) {
  const bodies: unknown[] = [];
  const all = routes(overrides);
  const post = all["POST /v1/connections"];
  const cwd = await makeTempCwd("postgres-connect-service-");
  const result = await createTestCli({
    commands: mountsFor(["postgres"]),
    groups: {
      postgres: { brief: "Databases" },
      "postgres backup": { brief: "Backups" },
      "postgres pitr": { brief: "Restores" },
      "postgres connection": { brief: "Connections" },
    },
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
    managementApi: {
      client: fakeManagementClient({
        ...all,
        "POST /v1/connections": (init: Init) => {
          bodies.push(init.body);
          return post(init);
        },
      }),
    },
    now: () => new Date(0),
  }).run(["postgres", "connection", ...argv], {
    cwd,
    ...(answers ? { answers, isTty: { stdin: true, stdout: true } } : {}),
  });
  expect(result.stdout + result.stderr).not.toContain("secret");
  return { ...result, bodies };
}

const CREATE = [
  "create",
  "orders-db",
  "--service",
  "web",
  "--project",
  PROJECT.id,
];

describe("postgres connection create --service", () => {
  it("connects the Service and prints no URL", async () => {
    const result = await run(CREATE);

    expect(result.exitCode).toBe(0);
    expect(result.bodies).toEqual([
      {
        databaseId: "db_1",
        serviceId: "svc_1",
        variableKey: "DATABASE_URL",
        variableEndpoint: "direct",
      },
    ]);
    expect(result.stdout).toBe("con_1\tDATABASE_URL\n");
    expect(result.stderr).toMatchInlineSnapshot(`
      "▸ connect and redeploy web
      ✔ connect and redeploy web
      ✔ Connected Service "web" to database "orders-db" in acme-app / main.

      variable:    DATABASE_URL on web (direct URL)
      connection:  con_1
      url:         https://hello.prisma.app

      → Open web: prisma service open web --project proj_1
      "
    `);
  });

  it("saves the pooled URL under the given variable and connection name", async () => {
    const result = await run([
      ...CREATE,
      "--variable",
      "ORDERS_URL",
      "--pooled",
      "--name",
      "orders",
    ]);

    expect(result.exitCode).toBe(0);
    expect(result.bodies).toEqual([
      {
        databaseId: "db_1",
        serviceId: "svc_1",
        name: "orders",
        variableKey: "ORDERS_URL",
        variableEndpoint: "pooled",
      },
    ]);
    expect(result.stderr).toContain("ORDERS_URL on web (pooled URL)");
  });

  it("describes the connection in --json without the URL", async () => {
    const result = await run([...CREATE, "--json"]);

    expect(result.exitCode).toBe(0);
    expect(printedResult(result.stdout)).toEqual({
      target: "service",
      changed: true,
      project: { id: "proj_1", name: "acme-app" },
      database: {
        id: "db_1",
        name: "orders-db",
        branch: { name: "main" },
        status: "ready",
      },
      connection: {
        id: "con_1",
        name: "web",
        createdAt: "2026-12-28T09:14:02.000Z",
      },
      service: { id: "svc_1", name: "web" },
      variable: { key: "DATABASE_URL" },
      pooled: false,
    });
  });

  it("does not report a redeploy for a Service without a version", async () => {
    const result = await run(CREATE, {
      "GET /v1/apps": () => ({
        data: page([{ ...WEB, latestDeploymentId: null }]),
      }),
    });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toMatchInlineSnapshot(`
      "✔ Connected Service "web" to database "orders-db" in acme-app / main.
      ℹ web has no version yet. Its first deploy uses the variable.

      variable:    DATABASE_URL on web (direct URL)
      connection:  con_1

      → Deploy web: prisma deploy
      "
    `);
  });

  it("finds the Service on the Branch that --branch names", async () => {
    const asked: unknown[] = [];
    const result = await run([...CREATE, "--branch", "staging"], {
      "GET /v1/apps": (init) => {
        asked.push(init.params?.query?.branchGitName);
        return { data: page([WEB]) };
      },
    });

    expect(result.exitCode).toBe(0);
    expect(asked).toEqual(["staging"]);
    expect(result.stderr).toContain(
      "prisma service open web --project proj_1 --branch staging",
    );
  });

  it("takes the Service and the database by address", async () => {
    const fixture: AddressFixture = {
      projects: [
        {
          id: "proj_1",
          name: "acme-app",
          logicalId: "shop",
          workspace: WORKSPACE,
        },
      ],
      branches: {
        proj_1: [
          {
            id: "br_1",
            gitName: "main",
            isDefault: true,
            role: "production",
          },
        ],
      },
      services: [
        {
          ...WEB,
          projectId: "proj_1",
          branchId: "br_1",
          logicalId: "shop.web",
        },
      ],
      databases: [{ ...DATABASE, branchId: "br_1", logicalId: "shop.orders" }],
    };
    const listing = (path: string) => (init: Init) => {
      const data = addressListing(fixture, path, init.params);
      if (data === undefined) {
        throw new Error(`no listing for ${path}`);
      }
      return { data };
    };
    const byAddress = Object.fromEntries(
      [
        "/v1/projects",
        "/v1/projects/{projectId}/branches",
        "/v1/services",
        "/v1/databases",
        "/v1/buckets",
      ].map((path) => [`GET ${path}`, listing(path)]),
    );
    const result = await run(
      ["create", "@shop.orders", "--service", "@shop.web"],
      byAddress,
    );

    expect(result.exitCode).toBe(0);
    expect(result.bodies).toMatchObject([
      { databaseId: "db_1", serviceId: "svc_1" },
    ]);
    expect(result.stderr).toContain("prisma service open @shop.web\n");

    const named = await run(
      ["create", "@shop.orders", "--service", "web"],
      byAddress,
    );
    expect(named.stderr).toContain(
      "prisma service open web --project proj_1 --branch main\n",
    );
  });

  it("changes nothing when the Service already has the connection", async () => {
    const result = await run(CREATE, {
      "GET /v1/connections": (init) => {
        expect(init.params?.query?.serviceId).toBe("svc_1");
        return { data: page([CONNECTION]) };
      },
    });

    expect(result.exitCode).toBe(0);
    expect(result.bodies).toEqual([]);
    expect(result.stdout).toBe("con_1\tDATABASE_URL\n");
    expect(result.stderr).toMatchInlineSnapshot(`
      "ℹ Service "web" is already connected to database "orders-db". Nothing was changed.

      variable:    DATABASE_URL on web (direct URL)
      connection:  con_1
      "
    `);
  });

  it("finds the connection on a later page", async () => {
    const result = await run([...CREATE, "--json"], {
      "GET /v1/connections": (init) =>
        init.params?.query?.cursor === "next"
          ? { data: page([CONNECTION]) }
          : {
              data: {
                data: [],
                pagination: { hasMore: true, nextCursor: "next" },
              },
            },
    });

    expect(printedResult(result.stdout)).toMatchObject({
      changed: false,
      connection: { id: "con_1" },
    });
  });

  it.each([
    ["another database", { database: { id: "db_9", name: "other" } }],
    [
      "the pooled URL",
      { variables: [{ key: "DATABASE_URL", endpoint: "pooled" }] },
    ],
  ])("fails when a connection fills the variable with %s", async (_, other) => {
    const result = await run([...CREATE, "--json"], {
      "GET /v1/connections": () => ({
        data: page([{ ...CONNECTION, ...other }]),
      }),
    });

    expect(result.exitCode).toBe(2);
    expect(result.bodies).toEqual([]);
    expect(result.envelope).toMatchObject({
      error: {
        code: "VARIABLE.ALREADY_EXISTS",
        summary: "DATABASE_URL is already set on web.",
        why: "The connection con_1 fills it. Nothing was changed.",
        meta: { keys: ["DATABASE_URL"], connectionId: "con_1" },
        nextActions: [
          {
            command:
              "prisma postgres connection create orders-db --service web --variable ORDERS_DB_URL --project proj_1",
          },
          { command: "prisma postgres connection delete con_1" },
        ],
      },
    });
  });

  it("fails when the variable was set by hand", async () => {
    const result = await run(CREATE, {
      "POST /v1/connections": () =>
        apiError(409, { code: "variable-key-taken", message: "Taken." }),
    });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatchInlineSnapshot(`
      "▸ connect and redeploy web
      ✘ connect and redeploy web
      ✘ [VARIABLE.ALREADY_EXISTS] DATABASE_URL is already set on web.
        why: Nothing was changed.
      → Use another variable: prisma postgres connection create orders-db --service web --variable ORDERS_DB_URL --project proj_1
      → Or delete DATABASE_URL from web in Console, then run the command again.
      "
    `);
  });

  it("suggests a variable that is not the one that is taken", async () => {
    const result = await run([...CREATE, "--variable", "ORDERS_DB_URL"], {
      "POST /v1/connections": () =>
        apiError(409, { code: "variable-key-taken", message: "Taken." }),
    });

    expect(result.stderr).toContain("--variable SECOND_ORDERS_DB_URL");
  });

  it("fails when the database is on another Branch", async () => {
    const staging = { ...DATABASE, branchGitName: "staging" };
    const result = await run(CREATE, {
      "GET /v1/databases": () => ({ data: page([staging]) }),
      "GET /v1/databases/{databaseId}": () => ({ data: { data: staging } }),
      "POST /v1/connections": () =>
        apiError(422, {
          code: "database-on-another-branch",
          message: "Another Branch.",
        }),
    });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatchInlineSnapshot(`
      "▸ connect and redeploy web
      ✘ connect and redeploy web
      ✘ [POSTGRES.BRANCH_MISMATCH] Database "orders-db" is on another Branch than web.
        why: orders-db is on staging, and web is on main. A Service can only use a database on its own Branch, or one on no Branch. Nothing was changed.
      → List the databases on main: prisma postgres list --project proj_1 --branch main
      "
    `);
  });

  it("asks for write access when the API hides the Service or the database", async () => {
    const result = await run(CREATE, {
      "POST /v1/connections": () =>
        apiError(404, { code: "not-found", message: "Not found." }),
    });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatchInlineSnapshot(`
      "▸ connect and redeploy web
      ✘ connect and redeploy web
      ✘ [POSTGRES.API_ERROR] You can't connect "web" to "orders-db".
        why: This needs write access to both the Service and the database. Nothing was changed.
      → Ask a workspace admin for write access, then run the command again.
      "
    `);
  });

  it("reports the plan limit when the API answers 404 with that code", async () => {
    const result = await run([...CREATE, "--json"], {
      "POST /v1/connections": () =>
        apiError(404, { code: "planLimitReached", message: "Plan limit." }),
    });

    expect(result.envelope).toMatchObject({
      error: { code: "POSTGRES.PLAN_LIMIT_REACHED" },
    });
  });

  it.each([
    ["VARIABLE.ALREADY_EXISTS", 409, "variable-key-taken"],
    ["POSTGRES.BRANCH_MISMATCH", 422, "database-on-another-branch"],
    ["POSTGRES.API_ERROR", 404, "not-found"],
  ])("%s carries the API's status and code", async (code, status, apiCode) => {
    const result = await run([...CREATE, "--json"], {
      "POST /v1/connections": () =>
        apiError(status, { code: apiCode, message: "Refused." }),
    });

    expect(result.envelope).toMatchObject({
      error: { code, meta: { status, apiCode } },
    });
  });

  it("says what is saved when the new version does not go live", async () => {
    const answer: Routes = {
      "POST /v1/connections": () =>
        apiError(409, {
          code: "deployment-failed",
          message: "Created, but not live.",
          connectionId: "con_1",
          deploymentId: "cpv_1",
        }),
    };
    const result = await run(CREATE, answer);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatchInlineSnapshot(`
      "▸ connect and redeploy web
      ✘ connect and redeploy web
      ✘ [SERVICE.DEPLOY_FAILED] web is connected to "orders-db", but its new version did not go live.
        why: web stays on its previous version, without DATABASE_URL.
             The connection con_1 and the variable DATABASE_URL on web are saved. The next deploy uses them.
      → Read the logs: prisma service logs --version-id cpv_1
      → Fix the app, then deploy: prisma deploy
      → Or disconnect: prisma postgres connection delete con_1
      "
    `);

    const json = await run([...CREATE, "--json"], answer);
    expect(json.envelope).toMatchObject({
      error: {
        code: "SERVICE.DEPLOY_FAILED",
        meta: {
          connectionId: "con_1",
          serviceId: "svc_1",
          versionId: "cpv_1",
          variable: "DATABASE_URL",
          status: 409,
          apiCode: "deployment-failed",
        },
      },
    });
  });

  it("names no version when the API created none", async () => {
    const result = await run([...CREATE, "--json"], {
      "POST /v1/connections": () =>
        apiError(409, {
          code: "deployment-failed",
          message: "Created, but not live.",
          connectionId: "con_1",
          deploymentId: null,
        }),
    });

    const { error } = result.envelope as unknown as {
      error: { meta: object; nextActions: { command: string }[] };
    };
    expect(error.meta).not.toHaveProperty("versionId");
    expect(error.nextActions.map(({ command }) => command)).toEqual([
      "prisma deploy",
      "prisma postgres connection delete con_1",
    ]);
  });

  it("shows the API's message and hint for any other failure", async () => {
    const result = await run([...CREATE, "--json"], {
      "POST /v1/connections": () =>
        apiError(409, {
          code: "quota-exceeded",
          message: "The Service has too many variables.",
          hint: "Delete service variables you no longer need.",
        }),
    });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      error: {
        code: "POSTGRES.API_ERROR",
        why: "The Service has too many variables.",
        meta: { status: 409, apiCode: "quota-exceeded" },
        nextActions: [
          { label: "Delete service variables you no longer need." },
        ],
      },
    });
  });

  it("fails on a Service that does not exist", async () => {
    const result = await run([
      "create",
      "orders-db",
      "--service",
      "api",
      "--project",
      "proj_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      error: { code: "SERVICE.SELECTION_INVALID" },
    });
    expect(result.bodies).toEqual([]);
  });

  it.each([
    ["variable", ["--variable", "ORDERS_URL"], "--variable ORDERS_URL"],
    ["pooled", ["--pooled"], "--pooled"],
  ])("rejects --%s without --service", async (flag, argv, words) => {
    const result = await run(["create", "orders-db", ...argv, "--json"]);

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      error: {
        code: "CLI.INVALID_ARGUMENTS",
        summary: `--${flag} needs --service.`,
        nextActions: [
          {
            command: `prisma postgres connection create orders-db --service '<service>' ${words}`,
          },
        ],
      },
    });
  });
});

describe("postgres connection delete for a Service's connection", () => {
  const deleted: Routes = {
    "DELETE /v1/connections/{id}": () => ({ data: undefined }),
  };

  it("names the Service in the result", async () => {
    const result = await run(["delete", "con_1"], deleted, ["con_1"]);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toMatchInlineSnapshot(`
      "▸ disconnect and redeploy web
      ✔ disconnect and redeploy web
      ✔ Disconnected Service "web" from database "orders-db".

      connection:  con_1 (deleted)
      variable:    DATABASE_URL (removed from web)
      "
    `);
  });

  it("deletes nothing without consent", async () => {
    const result = await run(["delete", "con_1", "--json"], {
      "DELETE /v1/connections/{id}": () => {
        throw new Error("deleted without consent");
      },
    });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      error: {
        code: "CLI.CONSENT_REQUIRED",
        why: 'This disconnects Service "web" from database "orders-db": it removes DATABASE_URL from web, redeploys web, and deletes the credentials.',
      },
    });
  });

  it("names the Service and the variable in --json", async () => {
    const result = await run(
      ["delete", "con_1", "--confirm", "con_1", "--json"],
      deleted,
    );

    expect(printedResult(result.stdout)).toEqual({
      connection: {
        id: "con_1",
        service: { id: "svc_1", name: "web" },
        variables: [{ key: "DATABASE_URL", pooled: false }],
      },
    });
  });

  it("succeeds with a warning when the new version does not go live", async () => {
    const answer: Routes = {
      "DELETE /v1/connections/{id}": () =>
        apiError(409, {
          code: "deployment-failed",
          message: "Deleted, but not live.",
          connectionId: "con_1",
          deploymentId: "cpv_2",
        }),
    };
    const argv = ["delete", "con_1", "--confirm", "con_1"];
    const result = await run(argv, answer);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toMatchInlineSnapshot(`
      "▸ disconnect and redeploy web
      ✘ disconnect and redeploy web
      ✔ Disconnected Service "web" from database "orders-db".

      connection:  con_1 (deleted)
      variable:    DATABASE_URL (removed from web)

      ⚠ [SERVICE.DEPLOY_FAILED] The new version of web did not go live.
        why: web is disconnected. A version of it that still runs has a database URL that no longer works.
      → Read the logs: prisma service logs --version-id cpv_2
      → Deploy web: prisma deploy
      "
    `);

    const json = await run([...argv, "--json"], answer);
    expect(json.envelope).toMatchObject({
      ok: true,
      diagnostics: [
        {
          code: "SERVICE.DEPLOY_FAILED",
          severity: "warn",
          meta: {
            connectionId: "con_1",
            serviceId: "svc_1",
            versionId: "cpv_2",
            status: 409,
            apiCode: "deployment-failed",
          },
        },
      ],
    });
  });

  it("fails when the API deletes nothing", async () => {
    const result = await run(
      ["delete", "con_1", "--confirm", "con_1", "--json"],
      {
        "DELETE /v1/connections/{id}": () =>
          apiError(404, { code: "not-found", message: "Not found." }),
      },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      error: {
        code: "POSTGRES.API_ERROR",
        summary: "Failed to delete database connection",
      },
    });
  });
});

describe("postgres connection rotate for a Service's connection", () => {
  it("fails before it asks, and says how to replace the credentials", async () => {
    const result = await run(["rotate", "con_1"], {
      "GET /v1/connections/{id}": () => ({
        data: {
          data: {
            ...CONNECTION,
            variables: [{ key: "ORDERS_URL", endpoint: "pooled" }],
          },
        },
      }),
    });

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatchInlineSnapshot(`
      "✘ [POSTGRES.CONNECTION_IN_USE] Service "web" uses this connection, so it can't be rotated.
        why: Rotating deletes the credentials that web runs with. Nothing was changed.
      → Delete the connection: prisma postgres connection delete con_1
      → Then connect web again; add --branch if it is on a preview Branch: prisma postgres connection create db_1 --service svc_1 --variable ORDERS_URL --pooled
      "
    `);
  });
});
