import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ManagementApiClient } from "@prisma/cli-engine";
import { CliStructuredError } from "@prisma/cli-engine/protocol";
import { createTestCli, mintTestJwt } from "@prisma/cli-engine/testing";
import { parse as parseDotenv } from "dotenv";
import { describe, expect, it, onTestFinished } from "vitest";

import { cliGroups } from "../src/cli";
import { projectVariableAddCommand } from "../src/commands/project/variable/add";
import { projectVariableDeleteCommand } from "../src/commands/project/variable/delete";
import { projectVariableGroupCreateCommand } from "../src/commands/project/variable/group-create";
import { projectVariableGroupDeleteCommand } from "../src/commands/project/variable/group-delete";
import { projectVariableGroupListCommand } from "../src/commands/project/variable/group-list";
import { projectVariableGroupUpdateCommand } from "../src/commands/project/variable/group-update";
import { projectVariableListCommand } from "../src/commands/project/variable/list";
import { projectVariableUpdateCommand } from "../src/commands/project/variable/update";
import {
  parseAssignment,
  parseDotenvContents,
  readDotenvFile,
} from "../src/lib/variable/assignment";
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

const GROUPS_ROUTE = "/v1/projects/{projectId}/variable-groups";
const GROUP_ROUTE = "/v1/projects/{projectId}/variable-groups/{groupName}";
const KEYS_ROUTE =
  "/v1/projects/{projectId}/variable-groups/{groupName}/variables";
const KEY_ROUTE =
  "/v1/projects/{projectId}/variable-groups/{groupName}/variables/{key}";
const BRANCHES_ROUTE = "/v1/projects/{projectId}/branches";
const BRANCH_VARIABLES_ROUTE = "/v1/branches/{branchId}/variables";
const SERVICE_VARIABLES_ROUTE = "/v1/services/{serviceId}/variables";

interface GroupFixture {
  readonly id: string;
  readonly type: "variable-group";
  readonly url: string;
  readonly projectId: string;
  readonly name: string;
  readonly builtIn: boolean;
  readonly rule: { type: string; value: string } | null;
  readonly matchedBranchIds: string[];
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
}

// The built-in groups are not stored: their id is their name.
const PRODUCTION_GROUP: GroupFixture = {
  id: "production",
  type: "variable-group",
  url: "https://api.prisma.io/v1/projects/proj_1/variable-groups/production",
  projectId: "proj_1",
  name: "production",
  builtIn: true,
  rule: null,
  matchedBranchIds: ["br_main"],
  createdAt: null,
  updatedAt: null,
};

const PREVIEW_GROUP: GroupFixture = {
  id: "preview",
  type: "variable-group",
  url: "https://api.prisma.io/v1/projects/proj_1/variable-groups/preview",
  projectId: "proj_1",
  name: "preview",
  builtIn: true,
  rule: null,
  matchedBranchIds: ["br_1"],
  createdAt: null,
  updatedAt: null,
};

const CUSTOM_GROUP: GroupFixture = {
  id: "vgrp_custom",
  type: "variable-group",
  url: "https://api.prisma.io/v1/projects/proj_1/variable-groups/staging",
  projectId: "proj_1",
  name: "staging",
  builtIn: false,
  rule: { type: "equals", value: "staging" },
  matchedBranchIds: ["br_staging"],
  createdAt: "2024-01-01T00:00:00Z",
  updatedAt: "2024-01-01T00:00:00Z",
};

const BUILT_IN_GROUPS = [PRODUCTION_GROUP, PREVIEW_GROUP];
const ALL_GROUPS = [PRODUCTION_GROUP, PREVIEW_GROUP, CUSTOM_GROUP];

const MAIN_BRANCH = {
  id: "br_main",
  gitName: "main",
  role: "production",
  isDefault: true,
  variableGroup: { id: "production", name: "production", class: "production" },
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

interface VariableClientSpec {
  readonly groups?: readonly GroupFixture[];
  /** The keys each group holds, by group name. */
  readonly keys?: Readonly<Record<string, readonly string[]>>;
  readonly calls?: Call[];
  readonly routes?: Readonly<Record<string, Responder>>;
}

function branchVariable(group: string, key: string, updatedAt?: string) {
  return {
    type: "branch-variable",
    url: `https://api.prisma.io/v1/projects/proj_1/variable-groups/${group}/variables/${key}`,
    projectId: "proj_1",
    group,
    key,
    isManagedBySystem: false,
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: updatedAt ?? "2024-01-01T00:00:00Z",
  };
}

function apiFailure(status: number, code: string, message: string) {
  return {
    error: { error: { code, message } },
    response: new Response(null, { status }),
  };
}

function notFound(entity: string, id: string | undefined) {
  return apiFailure(
    404,
    "resource-not-found",
    `${entity} with id ${id} not found`,
  );
}

function page(data: unknown[]) {
  return { data: { data, pagination: { hasMore: false, nextCursor: null } } };
}

function branchesRoute(...branches: unknown[]): Responder {
  return () => page(branches);
}

/** A fake of the variable group API. A group route answers 404 for a group
 *  that `groups` does not hold, and a key route for a key that `keys` does
 *  not hold, as the API does. */
function variableClient(spec: VariableClientSpec = {}): ManagementApiClient {
  const groups = spec.groups ?? BUILT_IN_GROUPS;
  const groupRoutes = new Set([GROUP_ROUTE, KEYS_ROUTE, KEY_ROUTE]);

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one fake answers every endpoint these tests call.
  const dispatch = (method: string, apiPath: string, init: Call["init"]) => {
    const call: Call = { method, path: apiPath, init: init ?? {} };
    spec.calls?.push(call);
    const route = spec.routes?.[`${method} ${apiPath}`];
    if (route) {
      return route(call);
    }

    const params = call.init.params?.path ?? {};
    const group = groups.find(
      (g) => g.name === params.groupName || g.id === params.groupName,
    );
    if (groupRoutes.has(apiPath) && group === undefined) {
      return notFound("variable_group", params.groupName);
    }
    const groupName = group?.name ?? "";
    const keys = spec.keys?.[groupName] ?? [];
    const hasKey = params.key !== undefined && keys.includes(params.key);

    switch (`${method} ${apiPath}`) {
      case "GET /v1/projects":
        return { data: { data: PROJECTS } };
      case `GET ${BRANCHES_ROUTE}`:
        return page([]);
      case `GET ${GROUPS_ROUTE}`:
        return page([...groups]);
      case `POST ${GROUPS_ROUTE}`: {
        const body = call.init.body as {
          name: string;
          rule: GroupFixture["rule"];
        };
        return {
          data: {
            data: {
              ...CUSTOM_GROUP,
              id: "vgrp_new",
              url: `https://api.prisma.io/v1/projects/proj_1/variable-groups/${body.name}`,
              name: body.name,
              rule: body.rule,
              matchedBranchIds: [],
            },
          },
          response: new Response(null, { status: 201 }),
        };
      }
      case `GET ${GROUP_ROUTE}`:
        return { data: { data: group } };
      case `PATCH ${GROUP_ROUTE}`:
        return { data: { data: { ...group, ...(call.init.body as object) } } };
      case `DELETE ${GROUP_ROUTE}`:
        return { response: new Response(null, { status: 204 }) };
      case `GET ${KEYS_ROUTE}`:
        return page(keys.map((key) => branchVariable(groupName, key)));
      case `GET ${KEY_ROUTE}`:
        return hasKey
          ? { data: { data: branchVariable(groupName, params.key) } }
          : notFound("branch_variable", params.key);
      case `PUT ${KEY_ROUTE}`:
        return {
          data: {
            data: branchVariable(groupName, params.key, "2024-06-01T00:00:00Z"),
          },
          response: new Response(null, { status: hasKey ? 200 : 201 }),
        };
      case `DELETE ${KEY_ROUTE}`:
        return hasKey
          ? { response: new Response(null, { status: 204 }) }
          : notFound("branch_variable", params.key);
      case `GET ${BRANCH_VARIABLES_ROUTE}`:
      case `GET ${SERVICE_VARIABLES_ROUTE}`:
        return page([]);
      default:
        throw new Error(`unexpected request: ${method} ${apiPath}`);
    }
  };

  return {
    GET: async (apiPath: string, init: Call["init"]) =>
      dispatch("GET", apiPath, init),
    POST: async (apiPath: string, init: Call["init"]) =>
      dispatch("POST", apiPath, init),
    PUT: async (apiPath: string, init: Call["init"]) =>
      dispatch("PUT", apiPath, init),
    PATCH: async (apiPath: string, init: Call["init"]) =>
      dispatch("PATCH", apiPath, init),
    DELETE: async (apiPath: string, init: Call["init"]) =>
      dispatch("DELETE", apiPath, init),
  } as unknown as ManagementApiClient;
}

/** The variable group requests, in order, as `METHOD path`. */
function groupRequests(calls: readonly Call[]): string[] {
  return calls
    .filter((c) => c.path.startsWith(GROUPS_ROUTE))
    .map((c) => `${c.method} ${c.path}`);
}

function makeCli(
  client: ManagementApiClient,
  commands: Record<string, unknown> = {},
) {
  return createTestCli({
    commands: {
      "project variable add": projectVariableAddCommand,
      "project variable update": projectVariableUpdateCommand,
      "project variable delete": projectVariableDeleteCommand,
      "project variable list": projectVariableListCommand,
      "project variable group list": projectVariableGroupListCommand,
      "project variable group create": projectVariableGroupCreateCommand,
      "project variable group delete": projectVariableGroupDeleteCommand,
      "project variable group update": projectVariableGroupUpdateCommand,
      ...commands,
    },
    groups: {
      project: { brief: "Manage projects" },
      "project variable": { brief: "Manage project variables" },
      "project variable group": { brief: "Manage variable groups" },
    },
    sessions: [ACME_SESSION],
    selectedWorkspaceId: ACME_SESSION.workspaceId,
    managementApi: { client },
    now: () => new Date(0),
  });
}

async function pinnedCwd() {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "variable-test-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(path.join(cwd, ".prisma"), { recursive: true });
  await writeFile(
    path.join(cwd, ".prisma", "local.json"),
    `${JSON.stringify({ workspaceId: "ws_1", projectId: "proj_1" }, null, 2)}\n`,
    "utf8",
  );
  return cwd;
}

function humanBlocks(result: { presented?: unknown }): unknown[] {
  const presented = result.presented as
    | { presentation: { human: unknown[] } }
    | undefined;
  return presented?.presentation.human ?? [];
}

const CHECK_TOKEN_RE = /check.*token/i;

// ---------------------------------------------------------------------------
// Flag validation
// ---------------------------------------------------------------------------

describe("flag validation", () => {
  it.each([
    ["add", "KEY=val"],
    ["update", "KEY=val"],
    ["delete", "KEY"],
    ["list"],
  ])("variable %s does not accept --role", async (command, ...positionals) => {
    const result = await makeCli(variableClient()).run(
      [
        "project",
        "variable",
        command,
        ...positionals,
        "--role",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({ ok: false });
    expect(JSON.stringify(result.envelope)).toContain("role");
  });

  it("rejects add without --group", async () => {
    const result = await makeCli(variableClient()).run(
      ["project", "variable", "add", "KEY=val", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.MISSING_GROUP",
        summary: "prisma project variable add requires --group",
      },
    });
  });

  it.each([
    "add",
    "update",
    "delete",
  ])("variable %s does not accept --branch", async (command) => {
    const result = await makeCli(variableClient()).run(
      [
        "project",
        "variable",
        command,
        command === "delete" ? "KEY" : "KEY=val",
        "--branch",
        "feature/foo",
        "--group",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({ ok: false });
    expect(JSON.stringify(result.envelope)).toContain("branch");
  });
});

// ---------------------------------------------------------------------------
// variable add
// ---------------------------------------------------------------------------

describe("project variable add", () => {
  it("reads the group and the key, then PUTs the value to the group --group names", async () => {
    const calls: Call[] = [];
    const result = await makeCli(variableClient({ calls })).run(
      [
        "project",
        "variable",
        "add",
        "STRIPE_KEY=sk_test_xxx",
        "--group",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(groupRequests(calls)).toEqual([
      `GET ${GROUP_ROUTE}`,
      `GET ${KEY_ROUTE}`,
      `PUT ${KEY_ROUTE}`,
    ]);
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.init.params?.path).toEqual({
      projectId: "proj_1",
      groupName: "production",
      key: "STRIPE_KEY",
    });
    expect(put?.init.body).toEqual({ value: "sk_test_xxx" });
    expect(printedResult(result.stdout)).toEqual({
      project: { id: "proj_1", name: "Billing" },
      variableGroup: { id: "production", name: "production" },
      variables: [
        {
          key: "STRIPE_KEY",
          isManagedBySystem: false,
          createdAt: "2024-01-01T00:00:00Z",
          updatedAt: "2024-06-01T00:00:00Z",
        },
      ],
    });
  });

  it("reads a custom group once, then writes to it by its id", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS }),
    ).run(["project", "variable", "add", "KEY=val", "--group", "staging"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    expect(groupRequests(calls)).toEqual([
      `GET ${GROUP_ROUTE}`,
      `GET ${KEY_ROUTE}`,
      `PUT ${KEY_ROUTE}`,
    ]);
    const read = calls.find((c) => c.path === GROUP_ROUTE);
    expect(read?.init.params?.path).toMatchObject({ groupName: "staging" });
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.init.params?.path).toMatchObject({ groupName: "vgrp_custom" });
  });

  it("prints the key on stdout", async () => {
    const result = await makeCli(variableClient()).run(
      ["project", "variable", "add", "KEY=val", "--group", "preview"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("KEY\n");
  });

  it("fails with VARIABLE.ALREADY_EXISTS and writes nothing when the key exists", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, keys: { production: ["API_KEY"] } }),
    ).run(
      [
        "project",
        "variable",
        "add",
        "API_KEY=value",
        "--group",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.ALREADY_EXISTS",
        summary: 'Variable "API_KEY" already exists in group "production"',
        meta: { keys: ["API_KEY"] },
      },
    });
    expect(groupRequests(calls)).toEqual([
      `GET ${GROUP_ROUTE}`,
      `GET ${KEY_ROUTE}`,
    ]);
  });

  it("fails with VARIABLE.GROUP_NOT_FOUND when the group does not exist", async () => {
    const result = await makeCli(variableClient()).run(
      [
        "project",
        "variable",
        "add",
        "KEY=val",
        "--group",
        "nonexistent",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.GROUP_NOT_FOUND",
        why: 'The project has no variable group named "nonexistent".',
      },
    });
  });

  it("imports all variables from a dotenv file, checking the keys with one listing", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\nB=2\n", "utf8");

    const calls: Call[] = [];
    const result = await makeCli(variableClient({ calls })).run(
      [
        "project",
        "variable",
        "add",
        "--file",
        ".env",
        "--group",
        "production",
        "--json",
      ],
      { cwd },
    );

    expect(result.exitCode).toBe(0);
    expect(groupRequests(calls)).toEqual([
      `GET ${GROUP_ROUTE}`,
      `GET ${KEYS_ROUTE}`,
      `PUT ${KEY_ROUTE}`,
      `PUT ${KEY_ROUTE}`,
    ]);
    const puts = calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => c.init.params?.path?.key)).toEqual(["A", "B"]);
    expect(puts.map((c) => c.init.body)).toEqual([
      { value: "1" },
      { value: "2" },
    ]);
    expect(printedResult(result.stdout)).toEqual({
      project: { id: "proj_1", name: "Billing" },
      variableGroup: { id: "production", name: "production" },
      variables: ["A", "B"].map((key) => ({
        key,
        isManagedBySystem: false,
        createdAt: "2024-01-01T00:00:00Z",
        updatedAt: "2024-06-01T00:00:00Z",
      })),
      file: { path: ".env", count: 2 },
    });
  });
});

// ---------------------------------------------------------------------------
// variable update
// ---------------------------------------------------------------------------

describe("project variable update", () => {
  it("reads the group and the key, then PUTs the new value", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, keys: { production: ["API_KEY"] } }),
    ).run(
      [
        "project",
        "variable",
        "update",
        "API_KEY=new_value",
        "--group",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(groupRequests(calls)).toEqual([
      `GET ${GROUP_ROUTE}`,
      `GET ${KEY_ROUTE}`,
      `PUT ${KEY_ROUTE}`,
    ]);
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.init.params?.path).toEqual({
      projectId: "proj_1",
      groupName: "production",
      key: "API_KEY",
    });
    expect(put?.init.body).toEqual({ value: "new_value" });
    expect(printedResult(result.stdout)).toEqual({
      project: { id: "proj_1", name: "Billing" },
      variableGroup: { id: "production", name: "production" },
      variables: [
        {
          key: "API_KEY",
          isManagedBySystem: false,
          createdAt: "2024-01-01T00:00:00Z",
          updatedAt: "2024-06-01T00:00:00Z",
        },
      ],
    });
  });

  it("fails with VARIABLE.NOT_FOUND and writes nothing when the key is missing", async () => {
    const calls: Call[] = [];
    const result = await makeCli(variableClient({ calls })).run(
      [
        "project",
        "variable",
        "update",
        "MISSING=val",
        "--group",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.NOT_FOUND",
        summary: 'Variable "MISSING" not found in group "production"',
        meta: { keys: ["MISSING"] },
      },
    });
    expect(groupRequests(calls)).toEqual([
      `GET ${GROUP_ROUTE}`,
      `GET ${KEY_ROUTE}`,
      `GET ${GROUP_ROUTE}`,
    ]);
  });

  it("fails with VARIABLE.GROUP_NOT_FOUND and writes nothing when the group is missing", async () => {
    const calls: Call[] = [];
    const result = await makeCli(variableClient({ calls })).run(
      [
        "project",
        "variable",
        "update",
        "API_KEY=val",
        "--group",
        "ghost",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_NOT_FOUND" },
    });
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("updates file keys in a custom group, by the id of the group it read", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "API_KEY=new_value\n", "utf8");

    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({
        calls,
        groups: ALL_GROUPS,
        keys: { staging: ["API_KEY"] },
      }),
    ).run(
      [
        "project",
        "variable",
        "update",
        "--file",
        ".env",
        "--group",
        "staging",
        "--json",
      ],
      { cwd },
    );

    expect(result.exitCode).toBe(0);
    expect(groupRequests(calls)).toEqual([
      `GET ${GROUP_ROUTE}`,
      `GET ${KEYS_ROUTE}`,
      `PUT ${KEY_ROUTE}`,
    ]);
    const lookup = calls.find((c) => c.path === KEYS_ROUTE);
    expect(lookup?.init.params?.path).toEqual({
      projectId: "proj_1",
      groupName: "vgrp_custom",
    });
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.init.params?.path).toMatchObject({
      groupName: "vgrp_custom",
      key: "API_KEY",
    });
  });
});

// ---------------------------------------------------------------------------
// variable delete
// ---------------------------------------------------------------------------

describe("project variable delete", () => {
  it("reads the group and the key, asks for consent, then DELETEs it", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, keys: { production: ["OLD_KEY"] } }),
    ).run(
      [
        "project",
        "variable",
        "delete",
        "OLD_KEY",
        "--group",
        "production",
        "--confirm",
        "OLD_KEY",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(groupRequests(calls)).toEqual([
      `GET ${GROUP_ROUTE}`,
      `GET ${KEY_ROUTE}`,
      `DELETE ${KEY_ROUTE}`,
    ]);
    expect(calls.at(-1)?.init.params?.path).toEqual({
      projectId: "proj_1",
      groupName: "production",
      key: "OLD_KEY",
    });
    expect(printedResult(result.stdout)).toEqual({
      project: { id: "proj_1", name: "Billing" },
      variableGroup: { id: "production", name: "production" },
      variable: { key: "OLD_KEY" },
    });
  });

  it.each([
    ["no --confirm", []],
    ["--yes", ["--yes"]],
  ])("refuses to delete with %s in a non-interactive run, and sends no DELETE", async (_name, flags) => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, keys: { production: ["OLD_KEY"] } }),
    ).run(
      [
        "project",
        "variable",
        "delete",
        "OLD_KEY",
        "--group",
        "production",
        ...flags,
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("fails with VARIABLE.NOT_FOUND before asking for consent when the key does not exist", async () => {
    const calls: Call[] = [];
    const result = await makeCli(variableClient({ calls })).run(
      [
        "project",
        "variable",
        "delete",
        "GHOST",
        "--group",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.NOT_FOUND",
        summary: 'Variable "GHOST" not found in group "production"',
      },
    });
    expect(groupRequests(calls)).toEqual([
      `GET ${GROUP_ROUTE}`,
      `GET ${KEY_ROUTE}`,
      `GET ${GROUP_ROUTE}`,
    ]);
  });

  it("fails with VARIABLE.GROUP_NOT_FOUND before asking for consent when the group does not exist", async () => {
    const result = await makeCli(variableClient()).run(
      [
        "project",
        "variable",
        "delete",
        "OLD_KEY",
        "--group",
        "ghost",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.GROUP_NOT_FOUND",
        why: 'The project has no variable group named "ghost".',
      },
    });
  });

  it("rejects a key that is not valid before calling the API", async () => {
    const calls: Call[] = [];
    const result = await makeCli(variableClient({ calls })).run(
      [
        "project",
        "variable",
        "delete",
        "old_key",
        "--group",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.KEY_INVALID" },
    });
    expect(calls).toEqual([]);
  });
});

// ---------------------------------------------------------------------------

describe("project variable list", () => {
  it("lists every group's keys as one list, each with its group", async () => {
    const result = await makeCli(
      variableClient({
        groups: ALL_GROUPS,
        keys: { production: ["STRIPE_KEY"], staging: ["API_URL"] },
      }),
    ).run(["project", "variable", "list", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    expect(printedResult(result.stdout)).toEqual({
      context: { project: { id: "proj_1", name: "Billing" } },
      items: [
        {
          key: "STRIPE_KEY",
          source: "group",
          variableGroup: { id: "production", name: "production" },
          isManagedBySystem: false,
          createdAt: "2024-01-01T00:00:00Z",
          updatedAt: "2024-01-01T00:00:00Z",
        },
        {
          key: "API_URL",
          source: "group",
          variableGroup: { id: "vgrp_custom", name: "staging" },
          isManagedBySystem: false,
          createdAt: "2024-01-01T00:00:00Z",
          updatedAt: "2024-01-01T00:00:00Z",
        },
      ],
      count: 2,
    });
  });

  it("names the group that --group narrows the list to in its context", async () => {
    const result = await makeCli(
      variableClient({ groups: ALL_GROUPS, keys: { staging: ["API_URL"] } }),
    ).run(["project", "variable", "list", "--group", "staging", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(printedResult(result.stdout)).toMatchObject({
      context: {
        project: { id: "proj_1", name: "Billing" },
        variableGroup: { id: "vgrp_custom", name: "staging" },
      },
      items: [{ key: "API_URL" }],
      count: 1,
    });
  });

  it("names each group's type in the human sections", async () => {
    const result = await makeCli(
      variableClient({
        groups: ALL_GROUPS,
        keys: { production: ["STRIPE_KEY"] },
      }),
    ).run(["project", "variable", "list"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    const human = humanBlocks(result);
    expect(human).toContainEqual({
      kind: "summary",
      status: "info",
      text: "Group: production (built-in)",
    });
    expect(human).toContainEqual({
      kind: "summary",
      status: "info",
      text: "Group: staging (custom)",
    });
    expect(human).toContainEqual({
      kind: "table",
      columns: ["key", "note"],
      rows: [["STRIPE_KEY", ""]],
    });
  });
});

describe("project variable list --branch", () => {
  it("lists what the branch receives, labels overrides, and marks managed-by-system keys", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({
        calls,
        routes: {
          [`GET ${BRANCHES_ROUTE}`]: branchesRoute({
            id: "br_feature",
            gitName: "feature/foo",
            role: "preview",
            isDefault: false,
            variableGroup: { id: "preview", name: "preview", class: "preview" },
          }),
          [`GET ${BRANCH_VARIABLES_ROUTE}`]: () =>
            page([
              {
                key: "API_URL",
                updatedAt: "2024-01-01T00:00:00Z",
                isManagedBySystem: false,
                source: { type: "group", group: "preview" },
              },
              {
                key: "COMPOSER_DATABASE_URL",
                updatedAt: "2024-01-01T00:00:00Z",
                isManagedBySystem: true,
                source: { type: "group", group: "preview" },
              },
              {
                key: "OLD_FLAG",
                updatedAt: "2024-01-01T00:00:00Z",
                isManagedBySystem: false,
                source: { type: "override" },
              },
            ]),
        },
      }),
    ).run(["project", "variable", "list", "--branch", "feature/foo"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    const received = calls.find((c) => c.path === BRANCH_VARIABLES_ROUTE);
    expect(received?.init.params?.path).toEqual({ branchId: "br_feature" });
    const human = humanBlocks(result);
    expect(human).toContainEqual({
      kind: "fields",
      rows: [
        { label: "project", value: "Billing" },
        { label: "branch", value: "feature/foo" },
        { label: "project variable group", value: "preview" },
      ],
    });
    expect(human).toContainEqual({
      kind: "table",
      columns: ["key", "source", "note"],
      rows: [
        ["API_URL", "group:preview", ""],
        ["COMPOSER_DATABASE_URL", "group:preview", "Managed by Prisma"],
        ["OLD_FLAG", "override", "Override"],
      ],
    });
  });

  it("reads the branch's group from the branch's variableGroup field", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          [`GET ${BRANCHES_ROUTE}`]: branchesRoute({
            id: "br_staging",
            gitName: "staging",
            role: "preview",
            isDefault: false,
            variableGroup: {
              id: "vgrp_custom",
              name: "staging",
              class: "custom",
            },
          }),
          [`GET ${BRANCH_VARIABLES_ROUTE}`]: () =>
            page([
              {
                key: "API_URL",
                updatedAt: "2024-01-01T00:00:00Z",
                isManagedBySystem: false,
                source: { type: "group", group: "staging" },
              },
            ]),
        },
      }),
    ).run(["project", "variable", "list", "--branch", "staging", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    expect(printedResult(result.stdout)).toEqual({
      context: {
        project: { id: "proj_1", name: "Billing" },
        branch: {
          id: "br_staging",
          name: "staging",
          role: "preview",
          variableGroup: { id: "vgrp_custom", name: "staging" },
        },
      },
      items: [
        {
          key: "API_URL",
          source: "group",
          variableGroup: { name: "staging" },
          isManagedBySystem: false,
          updatedAt: "2024-01-01T00:00:00Z",
        },
      ],
      count: 1,
    });
  });

  it("names where each key comes from in --json, and the service --service chose", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          [`GET ${BRANCHES_ROUTE}`]: branchesRoute(MAIN_BRANCH),
          "GET /v1/services": () => page([{ id: "cps_api", name: "api" }]),
          [`GET ${SERVICE_VARIABLES_ROUTE}`]: () =>
            page([
              {
                key: "OLD_FLAG",
                updatedAt: "2024-01-01T00:00:00Z",
                isManagedBySystem: false,
                source: { type: "override" },
              },
              {
                key: "PORT",
                updatedAt: "2024-01-01T00:00:00Z",
                isManagedBySystem: false,
                source: { type: "service", serviceId: "cps_api" },
              },
            ]),
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "list",
        "--branch",
        "main",
        "--service",
        "api",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(printedResult(result.stdout)).toEqual({
      context: {
        project: { id: "proj_1", name: "Billing" },
        branch: {
          id: "br_main",
          name: "main",
          role: "production",
          variableGroup: { id: "production", name: "production" },
        },
        service: { id: "cps_api", name: "api" },
      },
      items: [
        {
          key: "OLD_FLAG",
          source: "override",
          isManagedBySystem: false,
          updatedAt: "2024-01-01T00:00:00Z",
        },
        {
          key: "PORT",
          source: "service",
          service: { id: "cps_api", name: "api" },
          isManagedBySystem: false,
          updatedAt: "2024-01-01T00:00:00Z",
        },
      ],
      count: 2,
    });
  });

  it("names the service in the source field of the data lines", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          [`GET ${BRANCHES_ROUTE}`]: branchesRoute(MAIN_BRANCH),
          "GET /v1/services": () => page([{ id: "cps_api", name: "api" }]),
          [`GET ${SERVICE_VARIABLES_ROUTE}`]: () =>
            page([
              {
                key: "PORT",
                updatedAt: "2024-01-01T00:00:00Z",
                isManagedBySystem: false,
                source: { type: "service", serviceId: "cps_api" },
              },
            ]),
        },
      }),
    ).run(
      ["project", "variable", "list", "--branch", "main", "--service", "api"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("PORT\tservice:api\t\n");
  });
});

// ---------------------------------------------------------------------------
// variable group list
// ---------------------------------------------------------------------------

describe("project variable group list", () => {
  it("renders a table with name, type, rule, and branch count", async () => {
    const result = await makeCli(variableClient({ groups: ALL_GROUPS })).run(
      ["project", "variable", "group", "list"],
      { cwd: await pinnedCwd(), isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(humanBlocks(result)).toContainEqual({
      kind: "table",
      columns: ["name", "type", "rule", "branches"],
      rows: [
        ["production", "built-in", "production branch", "1"],
        ["preview", "built-in", "branches no custom group claims", "1"],
        ["staging", "custom", "= staging", "1"],
      ],
    });
  });

  it("lists the groups with their project in context, and leaves a built-in group's rule and times out", async () => {
    const result = await makeCli(variableClient({ groups: ALL_GROUPS })).run(
      ["project", "variable", "group", "list", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(printedResult(result.stdout)).toEqual({
      context: { project: { id: "proj_1", name: "Billing" } },
      items: [
        {
          id: "production",
          name: "production",
          builtIn: true,
          branches: [{ id: "br_main" }],
        },
        {
          id: "preview",
          name: "preview",
          builtIn: true,
          branches: [{ id: "br_1" }],
        },
        {
          id: "vgrp_custom",
          name: "staging",
          builtIn: false,
          rule: { type: "equals", value: "staging" },
          branches: [{ id: "br_staging" }],
          createdAt: "2024-01-01T00:00:00Z",
          updatedAt: "2024-01-01T00:00:00Z",
        },
      ],
      count: 3,
    });
  });

  it("renders an empty-state summary when there are no groups", async () => {
    const result = await makeCli(variableClient({ groups: [] })).run(
      ["project", "variable", "group", "list"],
      {
        cwd: await pinnedCwd(),
        isTty: { stdout: true },
      },
    );

    expect(result.exitCode).toBe(0);
    expect(humanBlocks(result)).toContainEqual(
      expect.objectContaining({
        kind: "summary",
        text: "No variable groups found.",
      }),
    );
  });
});

// ---------------------------------------------------------------------------
// variable group create
// ---------------------------------------------------------------------------

describe("project variable group create", () => {
  it("POSTs an equals rule to the project's group route", async () => {
    const calls: Call[] = [];
    const result = await makeCli(variableClient({ calls })).run(
      [
        "project",
        "variable",
        "group",
        "create",
        "staging",
        "--equals",
        "staging",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);

    const post = calls.find(
      (c) => c.method === "POST" && c.path === GROUPS_ROUTE,
    );
    expect(post?.init.params?.path).toEqual({ projectId: "proj_1" });
    expect(post?.init.body).toEqual({
      name: "staging",
      rule: { type: "equals", value: "staging" },
    });
    expect(printedResult(result.stdout)).toEqual({
      project: { id: "proj_1", name: "Billing" },
      variableGroup: {
        id: "vgrp_new",
        name: "staging",
        builtIn: false,
        rule: { type: "equals", value: "staging" },
        branches: [],
        createdAt: "2024-01-01T00:00:00Z",
        updatedAt: "2024-01-01T00:00:00Z",
      },
    });
  });

  it("POSTs a startsWith rule when --starts-with is given", async () => {
    const calls: Call[] = [];
    const result = await makeCli(variableClient({ calls })).run(
      [
        "project",
        "variable",
        "group",
        "create",
        "features",
        "--starts-with",
        "feat/",
      ],
      { cwd: await pinnedCwd(), isTty: { stdout: true } },
    );

    const post = calls.find(
      (c) => c.method === "POST" && c.path === GROUPS_ROUTE,
    );
    expect(post?.init.body).toMatchObject({
      rule: { type: "startsWith", value: "feat/" },
    });
    expect(humanBlocks(result)).toContainEqual({
      kind: "fields",
      rows: [
        { label: "project", value: "Billing" },
        { label: "name", value: "features" },
        { label: "type", value: "custom" },
        { label: "rule", value: "starts-with feat/" },
        { label: "id", value: "vgrp_new" },
      ],
    });
  });

  it("fails when neither --equals nor --starts-with is given", async () => {
    const result = await makeCli(variableClient()).run(
      ["project", "variable", "group", "create", "staging", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_RULE_MISSING" },
    });
  });

  it("fails when both --equals and --starts-with are given", async () => {
    const result = await makeCli(variableClient()).run(
      [
        "project",
        "variable",
        "group",
        "create",
        "staging",
        "--equals",
        "staging",
        "--starts-with",
        "stag",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.CONFLICTING_FLAGS" },
    });
  });
});

// ---------------------------------------------------------------------------
// variable group update
// ---------------------------------------------------------------------------

describe("project variable group update", () => {
  it("PATCHes the group by its name, without listing the groups", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS }),
    ).run(
      [
        "project",
        "variable",
        "group",
        "update",
        "staging",
        "--starts-with",
        "stg/",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(groupRequests(calls)).toEqual([`PATCH ${GROUP_ROUTE}`]);
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch?.init.params?.path).toEqual({
      projectId: "proj_1",
      groupName: "staging",
    });
    expect(patch?.init.body).toEqual({
      rule: { type: "startsWith", value: "stg/" },
    });
    expect(printedResult(result.stdout)).toEqual({
      project: { id: "proj_1", name: "Billing" },
      variableGroup: {
        id: "vgrp_custom",
        name: "staging",
        builtIn: false,
        rule: { type: "startsWith", value: "stg/" },
        branches: [{ id: "br_staging" }],
        createdAt: "2024-01-01T00:00:00Z",
        updatedAt: "2024-01-01T00:00:00Z",
      },
    });
  });

  it.each([
    ["production", "--name", "live"],
    ["preview", "--name", "previews"],
    ["preview", "--equals", "staging"],
  ])("refuses to change the built-in %s group (%s)", async (name, flagName, value) => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS }),
    ).run(
      [
        "project",
        "variable",
        "group",
        "update",
        name,
        flagName,
        value,
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.BUILTIN_GROUP_UPDATE" },
    });
    expect(groupRequests(calls)).toEqual([]);
  });

  it("fails with VARIABLE.GROUP_NOT_FOUND when the group does not exist", async () => {
    const result = await makeCli(variableClient({ groups: ALL_GROUPS })).run(
      [
        "project",
        "variable",
        "group",
        "update",
        "ghost",
        "--name",
        "spirit",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.GROUP_NOT_FOUND",
        summary: "Failed to update variable group",
      },
    });
  });
});

// ---------------------------------------------------------------------------
// variable group delete
// ---------------------------------------------------------------------------

describe("project variable group delete", () => {
  it("reads the group, then DELETEs it by the id it read when --confirm is passed", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS }),
    ).run(
      [
        "project",
        "variable",
        "group",
        "delete",
        "staging",
        "--confirm",
        "staging",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(groupRequests(calls)).toEqual([
      `GET ${GROUP_ROUTE}`,
      `DELETE ${GROUP_ROUTE}`,
    ]);
    expect(calls.at(-1)?.init.params?.path).toEqual({
      projectId: "proj_1",
      groupName: "vgrp_custom",
    });
  });

  it.each([
    "preview",
    "production",
  ])("rejects deletion of the built-in %s group without calling the API", async (name) => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS }),
    ).run(
      [
        "project",
        "variable",
        "group",
        "delete",
        name,
        "--confirm",
        name,
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.BUILTIN_GROUP_DELETE" },
    });
    expect(calls).toEqual([]);
  });

  it("fails with VARIABLE.GROUP_NOT_FOUND before asking for consent", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS }),
    ).run(["project", "variable", "group", "delete", "ghost", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_NOT_FOUND" },
    });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("requires explicit consent when --confirm is omitted in non-interactive mode, and sends no DELETE", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS }),
    ).run(["project", "variable", "group", "delete", "staging", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("names the group, not the id it was addressed by, and takes the name as the token", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS }),
    ).run(
      [
        "project",
        "variable",
        "group",
        "delete",
        "vgrp_custom",
        "--confirm",
        "staging",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(printedResult(result.stdout)).toEqual({
      project: { id: "proj_1", name: "Billing" },
      variableGroup: { id: "vgrp_custom", name: "staging" },
    });
    expect(calls.at(-1)?.init.params?.path).toEqual({
      projectId: "proj_1",
      groupName: "vgrp_custom",
    });
  });

  it("asks about the group by its name when it was addressed by its id, and sends no DELETE unconfirmed", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS }),
    ).run(["project", "variable", "group", "delete", "vgrp_custom"], {
      cwd: await pinnedCwd(),
      stdin: "",
      isTty: { stdin: true, stdout: true, stderr: true },
    });

    expect(result.exitCode).toBe(3);
    expect(result.stderr).toContain(
      'Delete variable group "staging" and all its variables?',
    );
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("exits 3 when the consent prompt is cancelled interactively, and sends no DELETE", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS }),
    ).run(["project", "variable", "group", "delete", "staging", "--json"], {
      cwd: await pinnedCwd(),
      stdin: "",
      isTty: { stdin: true, stdout: true },
    });

    expect(result.exitCode).toBe(3);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.PROMPT_CANCELLED" },
    });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Checks before writing, file imports, and list filters
// ---------------------------------------------------------------------------

describe("project variable writes check the group first", () => {
  it("add --file names every existing key and writes nothing", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "NEW=1\nA=2\nB=3\n", "utf8");
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, keys: { production: ["A", "B"] } }),
    ).run(
      [
        "project",
        "variable",
        "add",
        "--file",
        ".env",
        "--group",
        "production",
        "--json",
      ],
      { cwd },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.ALREADY_EXISTS", meta: { keys: ["A", "B"] } },
    });
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("add --file fails with VARIABLE.GROUP_NOT_FOUND before writing when the group is missing", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\n", "utf8");
    const calls: Call[] = [];
    const result = await makeCli(variableClient({ calls })).run(
      [
        "project",
        "variable",
        "add",
        "--file",
        ".env",
        "--group",
        "ghost",
        "--json",
      ],
      { cwd },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_NOT_FOUND" },
    });
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("update --file fails with VARIABLE.NOT_FOUND and writes nothing when a key is missing", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\nMISSING=2\n", "utf8");
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, keys: { production: ["A"] } }),
    ).run(
      [
        "project",
        "variable",
        "update",
        "--file",
        ".env",
        "--group",
        "production",
        "--json",
      ],
      { cwd },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.NOT_FOUND", meta: { keys: ["MISSING"] } },
    });
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("add --file prints each written key on stdout", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\nB=2\n", "utf8");
    const result = await makeCli(variableClient()).run(
      ["project", "variable", "add", "--file", ".env", "--group", "production"],
      { cwd },
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("A\nB\n");
  });

  it("rejects a key that starts with a digit with VARIABLE.KEY_INVALID", async () => {
    const calls: Call[] = [];
    const result = await makeCli(variableClient({ calls })).run(
      [
        "project",
        "variable",
        "add",
        "1KEY=value",
        "--group",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.KEY_INVALID",
        why: expect.stringContaining("starts with a digit"),
      },
    });
    expect(calls).toEqual([]);
  });

  it("reads the value from the environment when only the key is given", async () => {
    const calls: Call[] = [];
    const result = await makeCli(variableClient({ calls })).run(
      ["project", "variable", "add", "API_URL", "--group", "production"],
      { cwd: await pinnedCwd(), env: { API_URL: "https://api.example" } },
    );

    expect(result.exitCode).toBe(0);
    const put = calls.find((c) => c.method === "PUT");
    expect(put?.init.params?.path).toMatchObject({ key: "API_URL" });
    expect(put?.init.body).toEqual({ value: "https://api.example" });
  });
});

describe("project variable list filters", () => {
  it("--group production reads that group and lists only its keys", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({
        calls,
        groups: ALL_GROUPS,
        keys: { production: ["STRIPE_KEY"] },
      }),
    ).run(["project", "variable", "list", "--group", "production"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("production\tSTRIPE_KEY\t\n");
    expect(groupRequests(calls)).toEqual([
      `GET ${GROUP_ROUTE}`,
      `GET ${KEYS_ROUTE}`,
    ]);
  });

  it("rejects --branch and --group together", async () => {
    const result = await makeCli(variableClient()).run(
      [
        "project",
        "variable",
        "list",
        "--branch",
        "feature/foo",
        "--group",
        "staging",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.CONFLICTING_FLAGS" },
    });
  });

  it("fails with VARIABLE.GROUP_NOT_FOUND for an unknown --group", async () => {
    const result = await makeCli(variableClient()).run(
      ["project", "variable", "list", "--group", "nope", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_NOT_FOUND" },
    });
  });

  it("fails with VARIABLE.BRANCH_NOT_FOUND for an unknown --branch", async () => {
    const result = await makeCli(variableClient()).run(
      ["project", "variable", "list", "--branch", "ghost", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.BRANCH_NOT_FOUND" },
    });
  });

  it("resolves --service by name and lists what that service receives", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({
        calls,
        routes: {
          [`GET ${BRANCHES_ROUTE}`]: branchesRoute(MAIN_BRANCH),
          "GET /v1/services": () => page([{ id: "cps_api", name: "api" }]),
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "list",
        "--branch",
        "main",
        "--service",
        "api",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls
        .filter((c) => c.path === "/v1/services")
        .map((c) => c.init.params?.query),
    ).toEqual([{ projectId: "proj_1", branchId: "br_main" }]);
    const received = calls.find((c) => c.path === SERVICE_VARIABLES_ROUTE);
    expect(received?.init.params?.path).toEqual({ serviceId: "cps_api" });
    expect(calls.some((c) => c.path === BRANCH_VARIABLES_ROUTE)).toBe(false);
  });

  it("resolves a cps_ id through the branch's service list", async () => {
    const calls: Call[] = [];
    await makeCli(
      variableClient({
        calls,
        routes: {
          "GET /v1/services": () => page([{ id: "cps_api123", name: "api" }]),
          [`GET ${BRANCHES_ROUTE}`]: branchesRoute(MAIN_BRANCH),
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "list",
        "--branch",
        "main",
        "--service",
        "cps_api123",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(
      calls
        .filter((c) => c.path === "/v1/services")
        .map((c) => c.init.params?.query),
    ).toEqual([{ projectId: "proj_1", branchId: "br_main" }]);
    const received = calls.find((c) => c.path === SERVICE_VARIABLES_ROUTE);
    expect(received?.init.params?.path).toEqual({ serviceId: "cps_api123" });
  });

  it("fails with VARIABLE.SERVICE_NOT_FOUND when no service matches the name", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          [`GET ${BRANCHES_ROUTE}`]: branchesRoute(MAIN_BRANCH),
          "GET /v1/services": () => page([{ id: "cps_other", name: "other" }]),
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "list",
        "--branch",
        "main",
        "--service",
        "api",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.SERVICE_NOT_FOUND" },
    });
  });

  it("fails with VARIABLE.API_ERROR when the services API call fails", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          [`GET ${BRANCHES_ROUTE}`]: branchesRoute(MAIN_BRANCH),
          "GET /v1/services": () => ({
            error: { error: { message: "Internal error" } },
            response: new Response(null, { status: 500 }),
          }),
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "list",
        "--branch",
        "main",
        "--service",
        "api",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.API_ERROR" },
    });
  });

  it("fails with VARIABLE.SERVICE_AMBIGUOUS when multiple services share the same name", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          [`GET ${BRANCHES_ROUTE}`]: branchesRoute(MAIN_BRANCH),
          "GET /v1/services": () =>
            page([
              { id: "cps_api1", name: "api" },
              { id: "cps_api2", name: "api" },
            ]),
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "list",
        "--branch",
        "main",
        "--service",
        "api",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.SERVICE_AMBIGUOUS" },
    });
  });

  it("fails with VARIABLE.BRANCH_REQUIRED when --service is given without --branch", async () => {
    const calls: Call[] = [];
    const result = await makeCli(variableClient({ calls })).run(
      ["project", "variable", "list", "--service", "api", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.BRANCH_REQUIRED",
        summary: "--service requires --branch",
      },
    });
    expect(calls).toEqual([]);
  });

  it("lists what the branch receives when --service is not given", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({
        calls,
        routes: { [`GET ${BRANCHES_ROUTE}`]: branchesRoute(MAIN_BRANCH) },
      }),
    ).run(["project", "variable", "list", "--branch", "main", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    const received = calls.find((c) => c.path === BRANCH_VARIABLES_ROUTE);
    expect(received?.init.params?.path).toEqual({ branchId: "br_main" });
    expect(calls.some((c) => c.path === SERVICE_VARIABLES_ROUTE)).toBe(false);
    expect(calls.some((c) => c.path === "/v1/services")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// variable API error mapping
// ---------------------------------------------------------------------------

describe("variable API error mapping", () => {
  it("maps a 401 from group-create to VARIABLE.AUTH_ERROR", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          [`POST ${GROUPS_ROUTE}`]: () => ({
            error: { error: { message: "Unauthorized" } },
            response: new Response(null, { status: 401 }),
          }),
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "group",
        "create",
        "staging",
        "--equals",
        "staging",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.AUTH_ERROR", meta: { status: 401 } },
    });
  });

  it("maps a 403 permission-denied from group-create to VARIABLE.GROUPS_NOT_ENABLED", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          [`POST ${GROUPS_ROUTE}`]: () =>
            apiFailure(
              403,
              "permission-denied",
              "Variable groups are not enabled for this workspace",
            ),
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "group",
        "create",
        "staging",
        "--equals",
        "staging",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    const envelope = result.envelope;
    expect(envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUPS_NOT_ENABLED" },
    });
    if (envelope === undefined || envelope.ok) {
      throw new Error("expected error envelope");
    }
    const nextActions: ReadonlyArray<{ label: string }> =
      envelope.error?.nextActions ?? [];
    expect(nextActions.every((a) => !CHECK_TOKEN_RE.test(a.label))).toBe(true);
  });

  it("maps 409 client-error from group-create to VARIABLE.GROUP_ALREADY_EXISTS", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          [`POST ${GROUPS_ROUTE}`]: () =>
            apiFailure(
              409,
              "client-error",
              "A group with this name already exists.",
            ),
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "group",
        "create",
        "staging",
        "--equals",
        "staging",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_ALREADY_EXISTS" },
    });
  });

  it("maps 409 quota-exceeded from group-create to VARIABLE.GROUP_LIMIT", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          [`POST ${GROUPS_ROUTE}`]: () =>
            apiFailure(
              409,
              "quota-exceeded",
              "Project has reached the group quota.",
            ),
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "group",
        "create",
        "staging",
        "--equals",
        "staging",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_LIMIT" },
    });
  });

  it.each([
    ["create", ["create", "staging", "--equals", "staging"], "POST"],
    ["update", ["update", "staging", "--equals", "release"], "PATCH"],
  ])("maps 409 rule-taken from group %s to VARIABLE.GROUP_RULE_CONFLICT, with the API's message", async (_name, args, method) => {
    const result = await makeCli(
      variableClient({
        groups: ALL_GROUPS,
        routes: {
          [`${method} ${method === "POST" ? GROUPS_ROUTE : GROUP_ROUTE}`]: () =>
            apiFailure(
              409,
              "rule-taken",
              'The group "qa" already has the rule equals staging.',
            ),
        },
      }),
    ).run(["project", "variable", "group", ...args, "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.GROUP_RULE_CONFLICT",
        why: 'The group "qa" already has the rule equals staging.',
      },
    });
  });

  it.each([
    ["create", ["create", "staging", "--equals", "staging"], "POST"],
    ["update", ["update", "staging", "--name", "qa"], "PATCH"],
  ])("maps 409 name-taken from group %s to VARIABLE.GROUP_ALREADY_EXISTS", async (_name, args, method) => {
    const result = await makeCli(
      variableClient({
        groups: ALL_GROUPS,
        routes: {
          [`${method} ${method === "POST" ? GROUPS_ROUTE : GROUP_ROUTE}`]: () =>
            apiFailure(409, "name-taken", 'A group named "qa" already exists.'),
        },
      }),
    ).run(["project", "variable", "group", ...args, "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.GROUP_ALREADY_EXISTS",
        why: 'A group named "qa" already exists.',
      },
    });
  });

  it("maps 409 from group update to VARIABLE.GROUP_ALREADY_EXISTS", async () => {
    const result = await makeCli(
      variableClient({
        groups: ALL_GROUPS,
        routes: {
          [`PATCH ${GROUP_ROUTE}`]: () =>
            apiFailure(
              409,
              "client-error",
              "A group with this name already exists.",
            ),
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "group",
        "update",
        "staging",
        "--name",
        "staging2",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_ALREADY_EXISTS" },
    });
  });

  it.each([
    ["uppercase letters", "INVALID_NAME"],
    ["a trailing separator", "qa-"],
    ["a double separator", "qa--1"],
    ["a slash", "feat/eu"],
    ["a built-in group's name", "preview"],
    ["more than 64 characters", "a".repeat(65)],
  ])("rejects a group name with %s before calling the API", async (_desc, name) => {
    const calls: Call[] = [];
    const result = await makeCli(variableClient({ calls })).run(
      [
        "project",
        "variable",
        "group",
        "create",
        name,
        "--equals",
        "staging",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_INVALID_NAME" },
    });
    expect(calls).toEqual([]);
  });

  it("rejects a new group name with a slash before calling the API", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS }),
    ).run(
      [
        "project",
        "variable",
        "group",
        "update",
        "staging",
        "--name",
        "staging/eu",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_INVALID_NAME" },
    });
    expect(calls).toEqual([]);
  });

  it("accepts a 64-character group name", async () => {
    const result = await makeCli(variableClient()).run(
      [
        "project",
        "variable",
        "group",
        "create",
        "a".repeat(64),
        "--equals",
        "staging",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
  });
});

describe("paginated variable list", () => {
  it("follows the cursor, the page's last key, through every page of a group", async () => {
    const cursors: unknown[] = [];
    const result = await makeCli(
      variableClient({
        routes: {
          [`GET ${KEYS_ROUTE}`]: (call) => {
            const cursor = call.init.params?.query?.cursor;
            cursors.push(cursor);
            if (cursor === undefined && cursors.length === 1) {
              return {
                data: {
                  data: [branchVariable("production", "FIRST")],
                  pagination: { hasMore: true, nextCursor: "FIRST" },
                },
              };
            }
            if (cursor !== "FIRST") {
              throw new Error(`unexpected cursor: ${String(cursor)}`);
            }
            return page([branchVariable("production", "SECOND")]);
          },
        },
      }),
    ).run(["project", "variable", "list", "--group", "production", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    const keys = printedResult(result.stdout).items.map(
      (item: { key: string }) => item.key,
    );
    expect(keys).toEqual(["FIRST", "SECOND"]);
    expect(cursors).toEqual([undefined, "FIRST"]);
  });
});

describe("paginated service lookup", () => {
  it("collects services across multiple pages when resolving --service by name", async () => {
    const calls: Call[] = [];
    const cursors: unknown[] = [];
    await makeCli(
      variableClient({
        calls,
        routes: {
          [`GET ${BRANCHES_ROUTE}`]: branchesRoute(MAIN_BRANCH),
          "GET /v1/services": (call) => {
            const cursor = call.init.params?.query?.cursor;
            cursors.push(cursor);
            if (cursor === undefined && cursors.length === 1) {
              return {
                data: {
                  data: [{ id: "cps_other", name: "other" }],
                  pagination: { hasMore: true, nextCursor: "cursor_2" },
                },
              };
            }
            if (cursor !== "cursor_2") {
              throw new Error(`unexpected cursor: ${String(cursor)}`);
            }
            return page([{ id: "cps_api", name: "api" }]);
          },
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "list",
        "--branch",
        "main",
        "--service",
        "api",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(cursors).toEqual([undefined, "cursor_2"]);
    expect(
      calls
        .filter((c) => c.path === "/v1/services")
        .map((c) => c.init.params?.query),
    ).toEqual([
      { projectId: "proj_1", branchId: "br_main" },
      { projectId: "proj_1", branchId: "br_main", cursor: "cursor_2" },
    ]);
    const received = calls.find((c) => c.path === SERVICE_VARIABLES_ROUTE);
    expect(received?.init.params?.path).toEqual({ serviceId: "cps_api" });
  });
});

describe("errors the API client raises", () => {
  it("passes a structured error from the API client through unchanged", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          [`GET ${GROUPS_ROUTE}`]: () => {
            throw new CliStructuredError(
              "CLI.CREDENTIALS_REQUIRED",
              "Sign in to continue",
            );
          },
        },
      }),
    ).run(["project", "variable", "list", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });

  it("reports a cancelled request as CLI.ABORTED", async () => {
    const controller = new AbortController();
    const result = await makeCli(
      variableClient({
        routes: {
          [`GET ${GROUPS_ROUTE}`]: () => {
            controller.abort();
            throw new DOMException("The operation was aborted.", "AbortError");
          },
        },
      }),
    ).run(["project", "variable", "list", "--json"], {
      cwd: await pinnedCwd(),
      abort: controller.signal,
    });

    expect(result.exitCode).toBe(130);
    expect(JSON.stringify(result.json)).toContain("CLI.ABORTED");
  });

  it("fails a group delete that the API answers with an empty error", async () => {
    const result = await makeCli(
      variableClient({
        groups: ALL_GROUPS,
        routes: {
          [`DELETE ${GROUP_ROUTE}`]: () => ({
            error: "",
            response: new Response(null, { status: 500 }),
          }),
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "group",
        "delete",
        "staging",
        "--confirm",
        "staging",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.API_ERROR", meta: { status: 500 } },
    });
  });

  it("fails a variable delete that the API answers with an empty error", async () => {
    const result = await makeCli(
      variableClient({
        keys: { production: ["OLD_KEY"] },
        routes: {
          [`DELETE ${KEY_ROUTE}`]: () => ({
            error: "",
            response: new Response(null, { status: 500 }),
          }),
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "delete",
        "OLD_KEY",
        "--group",
        "production",
        "--confirm",
        "OLD_KEY",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.API_ERROR", meta: { status: 500 } },
    });
  });
});

describe("dotenv files", () => {
  it.each([
    ["with = and with :", "A=1\nA: 2\n"],
    ["after a quoted value that ends with a backslash", 'A="x\\"\nA=2\n'],
  ])("refuses a key set twice, %s, and writes nothing", async (_name, contents) => {
    const calls: Call[] = [];
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), contents, "utf8");
    const result = await makeCli(variableClient({ calls })).run(
      [
        "project",
        "variable",
        "add",
        "--file",
        ".env",
        "--group",
        "production",
        "--json",
      ],
      { cwd },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.FILE_DUPLICATE_KEY",
        summary: '"A" is set twice in ".env"',
        why: "Lines 1 and 2 both set A.",
      },
    });
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it.each([
    ["a KEY: value line", "FOO: bar\nA=1\n"],
    ["a quoted value that ends with a backslash", 'A="x\\"\nB=2\n'],
    ["a quoted value over several lines", 'A="one\ntwo"\nB=2\n'],
    [
      "comments, export and blank lines",
      "# note\nexport A=1 # trailing\n\nB='two'\n",
    ],
  ])("reads %s as dotenv does", (_name, contents) => {
    expect(
      Object.fromEntries(
        parseDotenvContents(contents, ".env").map(({ key, value }) => [
          key,
          value,
        ]),
      ),
    ).toEqual(parseDotenv(contents));
  });
});

describe("the error code for each kind of bad variable input", () => {
  const target = { group: "production", project: undefined };
  const tooLong = "x".repeat(8193);

  function codeOf(run: () => unknown): string | undefined {
    try {
      run();
    } catch (error) {
      return (error as CliStructuredError).code;
    }
    return undefined;
  }

  it.each([
    ["no assignment", undefined, {}, "VARIABLE.ASSIGNMENT_REQUIRED"],
    ["an empty assignment", "", {}, "VARIABLE.ASSIGNMENT_REQUIRED"],
    ["an invalid key", "bad-key=1", {}, "VARIABLE.KEY_INVALID"],
    ["an invalid key alone", "bad-key", {}, "VARIABLE.KEY_INVALID"],
    ["a key not set in the shell", "MY_KEY", {}, "VARIABLE.VALUE_MISSING"],
    ["an empty value", "MY_KEY=", {}, "VARIABLE.VALUE_EMPTY"],
    [
      "a value over the limit",
      `MY_KEY=${tooLong}`,
      {},
      "VARIABLE.VALUE_TOO_LONG",
    ],
    [
      "a shell value over the limit",
      "MY_KEY",
      { MY_KEY: tooLong },
      "VARIABLE.VALUE_TOO_LONG",
    ],
  ])("reports %s on the command line with its own code", (_name, raw, env, code) => {
    expect(codeOf(() => parseAssignment(raw, "add", env, target))).toBe(code);
  });

  it.each([
    ["no assignments", "# nothing\n", "VARIABLE.FILE_EMPTY"],
    ["an invalid key", "bad-key=1\n", "VARIABLE.KEY_INVALID"],
    ["a key set twice", "A=1\nA=2\n", "VARIABLE.FILE_DUPLICATE_KEY"],
    ["an empty value", "A=\n", "VARIABLE.VALUE_EMPTY"],
    ["a value over the limit", `A=${tooLong}\n`, "VARIABLE.VALUE_TOO_LONG"],
  ])("reports a file with %s with its own code", (_name, contents, code) => {
    expect(codeOf(() => parseDotenvContents(contents, ".env"))).toBe(code);
  });

  it("reports a file that cannot be read as VARIABLE.FILE_UNREADABLE", async () => {
    await expect(
      readDotenvFile(os.tmpdir(), "no-such-file.env", "add", target),
    ).rejects.toMatchObject({ code: "VARIABLE.FILE_UNREADABLE" });
  });
});

// ---------------------------------------------------------------------------
// --file imports that stop part way
// ---------------------------------------------------------------------------

/** A PUT route that writes every key, except that it runs `onKey` for
 *  the key named `key`, and answers with what it returns. */
function putRoute(key: string, onKey: () => unknown): Responder {
  return (call) => {
    const written = call.init.params?.path?.key ?? "";
    if (written === key) {
      return onKey();
    }
    return { data: { data: branchVariable("production", written) } };
  };
}

/** The keys the import sent a PUT for, in order. */
function putKeys(calls: readonly Call[]): unknown[] {
  return calls
    .filter((call) => call.method === "PUT")
    .map((call) => call.init.params?.path?.key);
}

async function importFile(
  client: ManagementApiClient,
  options: { json?: boolean; abort?: AbortSignal } = {},
) {
  const cwd = await pinnedCwd();
  await writeFile(path.join(cwd, ".env"), "A=1\nB=2\nC=3\n", "utf8");
  return makeCli(client).run(
    [
      "project",
      "variable",
      "add",
      "--file",
      ".env",
      "--group",
      "production",
      ...(options.json === false ? [] : ["--json"]),
    ],
    { cwd, ...(options.abort ? { abort: options.abort } : {}) },
  );
}

describe("--file imports that stop part way", () => {
  it("keeps a cancelled import's report in the --json envelope, and names the key in flight", async () => {
    const calls: Call[] = [];
    const controller = new AbortController();
    const result = await importFile(
      variableClient({
        calls,
        routes: {
          [`PUT ${KEY_ROUTE}`]: putRoute("B", () => {
            controller.abort();
            throw new DOMException("The operation was aborted.", "AbortError");
          }),
        },
      }),
      { abort: controller.signal },
    );

    expect(result.exitCode).toBe(130);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.ABORTED" },
      diagnostics: [
        {
          code: "VARIABLE.FILE_IMPORT_STOPPED",
          severity: "warn",
          meta: { file: ".env", writtenKeys: ["A"], unconfirmedKey: "B" },
        },
      ],
    });
    expect(putKeys(calls)).toEqual(["A", "B"]);
  });

  it("names the written keys, and the key in flight as maybe written, in human output", async () => {
    const controller = new AbortController();
    const result = await importFile(
      variableClient({
        routes: {
          [`PUT ${KEY_ROUTE}`]: putRoute("B", () => {
            controller.abort();
            throw new DOMException("The operation was aborted.", "AbortError");
          }),
        },
      }),
      { json: false, abort: controller.signal },
    );

    expect(result.exitCode).toBe(130);
    expect(result.stderr).toContain(
      'Cancelled. These keys from ".env" were written before the cancellation: A. B may have been written.',
    );
  });

  it("reports a key whose write finished after the cancellation as written", async () => {
    const calls: Call[] = [];
    const controller = new AbortController();
    const result = await importFile(
      variableClient({
        calls,
        routes: {
          [`PUT ${KEY_ROUTE}`]: putRoute("B", () => {
            controller.abort();
            return { data: { data: branchVariable("production", "B") } };
          }),
        },
      }),
      { abort: controller.signal },
    );

    expect(result.exitCode).toBe(130);
    expect(result.envelope).toMatchObject({
      error: { code: "CLI.ABORTED" },
      diagnostics: [
        {
          code: "VARIABLE.FILE_IMPORT_STOPPED",
          meta: { file: ".env", writtenKeys: ["A", "B"] },
        },
      ],
    });
    expect(result.envelope?.diagnostics[0]?.meta).not.toHaveProperty(
      "unconfirmedKey",
    );
    expect(putKeys(calls)).toEqual(["A", "B"]);
  });

  it("keeps the API client's structured error when a write fails, and reports the keys written before it", async () => {
    const calls: Call[] = [];
    const result = await importFile(
      variableClient({
        calls,
        routes: {
          [`PUT ${KEY_ROUTE}`]: putRoute("B", () => {
            throw new CliStructuredError(
              "CLI.CREDENTIALS_REQUIRED",
              "Sign in to continue",
              {
                nextActions: [
                  {
                    kind: "run-command",
                    label: "prisma auth login",
                    command: "prisma auth login",
                  },
                ],
              },
            );
          }),
        },
      }),
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "CLI.CREDENTIALS_REQUIRED",
        nextActions: [{ kind: "run-command", command: "prisma auth login" }],
      },
      diagnostics: [
        {
          code: "VARIABLE.FILE_IMPORT_STOPPED",
          severity: "warn",
          meta: { file: ".env", writtenKeys: ["A"], failedKey: "B" },
        },
      ],
    });
    expect(putKeys(calls)).toEqual(["A", "B"]);
  });

  it("keeps a failed write's API error code, and reports the keys written before it", async () => {
    const calls: Call[] = [];
    const result = await importFile(
      variableClient({
        calls,
        routes: {
          [`PUT ${KEY_ROUTE}`]: putRoute("B", () => ({
            error: { error: { message: "boom" } },
            response: new Response(null, { status: 500 }),
          })),
        },
      }),
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.API_ERROR",
        summary: "Failed to add B",
        meta: { status: 500 },
      },
      diagnostics: [
        {
          code: "VARIABLE.FILE_IMPORT_STOPPED",
          meta: { file: ".env", writtenKeys: ["A"], failedKey: "B" },
        },
      ],
    });
    expect(putKeys(calls)).toEqual(["A", "B"]);
  });

  it("reports a write failure with no response as VARIABLE.FILE_APPLY_FAILED, and the key as maybe written", async () => {
    const calls: Call[] = [];
    const result = await importFile(
      variableClient({
        calls,
        routes: {
          [`PUT ${KEY_ROUTE}`]: putRoute("B", () => {
            throw new TypeError("fetch failed");
          }),
        },
      }),
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.FILE_APPLY_FAILED",
        summary: 'Failed to add "B" from ".env"',
        why: "fetch failed",
        meta: { file: ".env", failedKey: "B" },
      },
      diagnostics: [
        {
          code: "VARIABLE.FILE_IMPORT_STOPPED",
          summary:
            'These keys from ".env" were written before the failure: A. B may have been written.',
          meta: { file: ".env", writtenKeys: ["A"], unconfirmedKey: "B" },
          nextActions: [
            {
              kind: "user-choice",
              label:
                "Remove the keys the group now has from the file, fix the cause, and run the command again.",
            },
          ],
        },
      ],
    });
    expect(putKeys(calls)).toEqual(["A", "B"]);
  });

  it("passes a structured error from the API client through a single write unchanged", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          [`PUT ${KEY_ROUTE}`]: () => {
            throw new CliStructuredError(
              "CLI.CREDENTIALS_REQUIRED",
              "Sign in to continue",
            );
          },
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "add",
        "KEY=val",
        "--group",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

// ---------------------------------------------------------------------------
// Suggested commands repeat the user's own --group and --project
// ---------------------------------------------------------------------------

describe("suggested commands", () => {
  it.each([
    {
      name: "update KEY with KEY unset in the shell",
      args: ["update", "MY_KEY"],
      code: "VARIABLE.VALUE_MISSING",
      expected:
        "prisma project variable update MY_KEY=<value> --group staging --project Billing",
    },
    {
      name: "add with an invalid key",
      args: ["add", "bad-key=1"],
      code: "VARIABLE.KEY_INVALID",
      expected:
        "prisma project variable add STRIPE_KEY=<value> --group staging --project Billing",
    },
    {
      name: "add with no assignment",
      args: ["add"],
      code: "VARIABLE.ASSIGNMENT_REQUIRED",
      expected:
        "prisma project variable add KEY=<value> --group staging --project Billing",
    },
    {
      name: "add --file with a file that cannot be read",
      args: ["add", "--file", "missing.env"],
      code: "VARIABLE.FILE_UNREADABLE",
      expected:
        "prisma project variable add --file <path> --group staging --project Billing",
    },
  ])("$name: names the user's group and project, and runs nothing", async ({
    args,
    code,
    expected,
  }) => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS }),
    ).run(
      [
        "project",
        "variable",
        ...args,
        "--group",
        "staging",
        "--project",
        "Billing",
        "--json",
      ],
      { cwd: await pinnedCwd(), env: {} },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code },
    });
    const actions = result.envelope?.nextActions ?? [];
    expect(actions.map((action) => action.kind)).toEqual(["user-choice"]);
    expect(actions[0]?.label).toContain(expected);
    expect(JSON.stringify(result.envelope)).not.toContain("--group production");
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("delete with an invalid key: lists the user's group in the user's project", async () => {
    const result = await makeCli(variableClient({ groups: ALL_GROUPS })).run(
      [
        "project",
        "variable",
        "delete",
        "bad-key",
        "--group",
        "staging",
        "--project",
        "My App",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.KEY_INVALID",
        nextActions: [
          { kind: "user-choice" },
          {
            kind: "run-command",
            command:
              "prisma project variable list --group staging --project 'My App'",
          },
        ],
      },
    });
    expect(JSON.stringify(result.envelope)).not.toContain("--group production");
  });
});

describe("help", () => {
  it("shows reading a value from the shell without putting it on a command line", async () => {
    const result = await makeCli(variableClient()).run([
      "project",
      "variable",
      "add",
      "--help",
    ]);

    expect(result.stdout).toContain(
      "$ IFS= read -rs API_URL && export API_URL && prisma-test project variable add API_URL --group production",
    );
    expect(result.stdout).not.toContain("API_URL=");
  });

  it("says in update's help that a service can keep the old value after a deploy", async () => {
    const result = await makeCli(variableClient()).run([
      "project",
      "variable",
      "update",
      "--help",
    ]);
    const text = result.stdout.replace(/\s+│?\s*/g, " ");

    expect(text).toContain(
      "Deploy to apply the new value. If your app defines its services in code, for example in a module.ts, a service that the code doesn't pass the variable to can keep the old value after that deploy.",
    );
  });

  it("says in delete's help when running services keep the deleted value", async () => {
    const result = await makeCli(variableClient()).run([
      "project",
      "variable",
      "delete",
      "--help",
    ]);
    const text = result.stdout.replace(/\s+│?\s*/g, " ");

    expect(text).toContain(
      "Deploy to remove the value from running services. If your app defines its services in code, for example in a module.ts, a service that the code doesn't pass the variable to can keep the value after that deploy, even if it never reads it. To stop a leaked key from working, revoke it at its provider. If the deletion leaves a service without a variable it requires, the deploy stops, and the running services keep the value.",
    );
  });

  it("says in group create's help that custom groups never apply to production, and which rule wins", async () => {
    const result = await makeCli(variableClient()).run([
      "project",
      "variable",
      "group",
      "create",
      "--help",
    ]);
    const text = result.stdout.replace(/\s+│?\s*/g, " ");

    expect(text).toContain(
      "Custom groups never apply to the production branch, which always receives the production group.",
    );
    expect(text).toContain(
      "an --equals rule wins over a --starts-with rule, and of two prefixes the longest wins.",
    );
  });
});

describe("rule values", () => {
  it.each([
    ["a value with a space", "a b"],
    ["a value with ..", "feature/../main"],
    ["a value longer than 255 characters", "x".repeat(256)],
  ])("group create refuses %s before calling the API", async (_name, value) => {
    const calls: Call[] = [];
    const result = await makeCli(variableClient({ calls })).run(
      [
        "project",
        "variable",
        "group",
        "create",
        "staging",
        "--equals",
        value,
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_RULE_INVALID" },
    });
    expect(groupRequests(calls)).toEqual([]);
  });

  it("group update refuses a rule value with a space before calling the API", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS }),
    ).run(
      [
        "project",
        "variable",
        "group",
        "update",
        "staging",
        "--starts-with",
        "feat x/",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_RULE_INVALID" },
    });
    expect(groupRequests(calls)).toEqual([]);
  });

  it("accepts a 255-character rule value with letters, digits and . _ - /", async () => {
    const value = `feat_1.x-y/${"z".repeat(244)}`;
    const result = await makeCli(variableClient()).run(
      [
        "project",
        "variable",
        "group",
        "create",
        "staging",
        "--starts-with",
        value,
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(value).toHaveLength(255);
    expect(result.exitCode).toBe(0);
  });
});

describe("list --json", () => {
  it("reports the API's isManagedBySystem for a COMPOSER_ key, and marks it managed by Prisma only for people", async () => {
    const client = variableClient({ keys: { production: ["COMPOSER_APP"] } });
    const json = await makeCli(client).run(
      ["project", "variable", "list", "--group", "production", "--json"],
      { cwd: await pinnedCwd() },
    );
    const human = await makeCli(client).run(
      ["project", "variable", "list", "--group", "production"],
      { cwd: await pinnedCwd() },
    );

    expect(json.exitCode).toBe(0);
    expect(printedResult(json.stdout).items).toEqual([
      expect.objectContaining({
        key: "COMPOSER_APP",
        isManagedBySystem: false,
      }),
    ]);
    expect(human.stderr).toContain("Managed by Prisma");
  });
});

describe("read commands suggested after a failure", () => {
  const branchServices = (
    services: ReadonlyArray<{ id: string; name: string }>,
  ) => ({
    [`GET ${BRANCHES_ROUTE}`]: branchesRoute(MAIN_BRANCH),
    "GET /v1/services": () => page([...services]),
  });

  it.each([
    {
      name: "an unknown --branch",
      routes: {},
      args: ["list", "--branch", "ghost"],
      command: "prisma branch list --project Billing",
    },
    {
      name: "an unknown --service",
      routes: branchServices([{ id: "cps_other", name: "other" }]),
      args: ["list", "--branch", "main", "--service", "api"],
      command: "prisma service list --project Billing --branch main",
    },
    {
      name: "an ambiguous --service",
      routes: branchServices([
        { id: "cps_api1", name: "api" },
        { id: "cps_api2", name: "api" },
      ]),
      args: ["list", "--branch", "main", "--service", "api"],
      command: "prisma service list --project Billing --branch main",
    },
    {
      name: "an unknown --group",
      routes: {},
      args: ["list", "--group", "ghost"],
      command: "prisma project variable group list --project Billing",
    },
  ])("$name: the suggested command reads the same project", async ({
    routes,
    args,
    command,
  }) => {
    const result = await makeCli(variableClient({ routes })).run(
      ["project", "variable", ...args, "--project", "Billing", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope?.ok).toBe(false);
    expect(result.envelope?.nextActions).toContainEqual(
      expect.objectContaining({ kind: "run-command", command }),
    );
  });

  it.each([
    [
      "a name or rule another group has",
      "conflict",
      "prisma project variable group list --project Billing",
    ],
    [
      "the group limit",
      "quota-exceeded",
      "prisma project variable group delete <name> --project Billing",
    ],
  ])("group create refused for %s names the same project", async (_name, code, command) => {
    const result = await makeCli(
      variableClient({
        routes: {
          [`POST ${GROUPS_ROUTE}`]: () => apiFailure(409, code, "refused"),
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "group",
        "create",
        "staging",
        "--equals",
        "staging",
        "--project",
        "Billing",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(JSON.stringify(result.envelope?.nextActions)).toContain(command);
  });

  it.each([
    ["delete", ["production", "--confirm", "production"]],
    ["update", ["production", "--name", "live"]],
  ])("group %s of a built-in group names the same project", async (command, args) => {
    const result = await makeCli(variableClient()).run(
      [
        "project",
        "variable",
        "group",
        command,
        ...args,
        "--project",
        "Billing",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(JSON.stringify(result.envelope?.nextActions)).toContain(
      "prisma project variable group list --project Billing",
    );
  });
});

describe("the service lookup of list --service", () => {
  it("maps a 401 to VARIABLE.AUTH_ERROR, as every other variable request does", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          [`GET ${BRANCHES_ROUTE}`]: branchesRoute(MAIN_BRANCH),
          "GET /v1/services": () => apiFailure(401, "unauthorized", "no"),
        },
      }),
    ).run(
      [
        "project",
        "variable",
        "list",
        "--branch",
        "main",
        "--service",
        "api",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.AUTH_ERROR",
        summary: 'Failed to list services on branch "main"',
        meta: { status: 401, apiCode: "unauthorized" },
      },
    });
  });
});

describe("the advice after a cancelled --file import", () => {
  it.each([
    [
      "add",
      {},
      "Remove the keys the group now has from the file, and run the command again.",
    ],
    [
      "update",
      { production: ["A", "B", "C"] },
      "Run the command again with the same file: writing a key again sets the same value.",
    ],
  ])("%s: says what to run again", async (command, keys, label) => {
    const controller = new AbortController();
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\nB=2\nC=3\n", "utf8");
    const result = await makeCli(
      variableClient({
        keys,
        routes: {
          [`PUT ${KEY_ROUTE}`]: putRoute("B", () => {
            controller.abort();
            throw new DOMException("The operation was aborted.", "AbortError");
          }),
        },
      }),
    ).run(
      [
        "project",
        "variable",
        command,
        "--file",
        ".env",
        "--group",
        "production",
        "--json",
      ],
      { cwd, abort: controller.signal },
    );

    expect(result.envelope?.diagnostics).toEqual([
      expect.objectContaining({
        code: "VARIABLE.FILE_IMPORT_STOPPED",
        nextActions: [{ kind: "user-choice", label }],
      }),
    ]);
  });
});

describe("the group help", () => {
  it("says that custom groups apply only to preview branches, and which group wins", () => {
    const variable = cliGroups["project variable"]?.description ?? "";
    const group = cliGroups["project variable group"]?.description ?? "";

    expect(variable).toContain(
      "The production branch always receives production.",
    );
    expect(variable).toContain(
      "and preview only when no custom group picks it",
    );
    expect(group).toContain(
      "Custom groups apply only to preview branches: the production branch always receives production.",
    );
    expect(group).toContain("of two prefixes the longest wins");
  });
});

describe("list data lines", () => {
  it("carry the note field in the --branch view, empty when there is none", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          [`GET ${BRANCHES_ROUTE}`]: branchesRoute(MAIN_BRANCH),
          [`GET ${BRANCH_VARIABLES_ROUTE}`]: () =>
            page([
              {
                key: "API_URL",
                updatedAt: "2024-01-01T00:00:00Z",
                isManagedBySystem: false,
                source: { type: "group", group: "production" },
              },
              {
                key: "OLD_FLAG",
                updatedAt: "2024-01-01T00:00:00Z",
                isManagedBySystem: false,
                source: { type: "override" },
              },
            ]),
        },
      }),
    ).run(["project", "variable", "list", "--branch", "main"], {
      cwd: await pinnedCwd(),
    });

    expect(result.stdout).toBe(
      "API_URL\tgroup:production\t\nOLD_FLAG\toverride\tOverride\n",
    );
  });

  it("carry the note field in the group view", async () => {
    const result = await makeCli(
      variableClient({ keys: { production: ["COMPOSER_APP"] } }),
    ).run(["project", "variable", "list", "--group", "production"], {
      cwd: await pinnedCwd(),
    });

    expect(result.stdout).toBe("production\tCOMPOSER_APP\tManaged by Prisma\n");
  });
});

describe("list --branch with an unknown branch", () => {
  it("says that no branch has the git name, without claiming a deploy creates one", async () => {
    const result = await makeCli(variableClient()).run(
      ["project", "variable", "list", "--branch", "ghost", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.BRANCH_NOT_FOUND",
        why: 'No branch with the git name "ghost" was found in the project.',
      },
    });
  });
});

describe("a --file import cancelled while a write does not answer", () => {
  it("stops at once and reports the keys written, and the key in flight", async () => {
    const calls: Call[] = [];
    const controller = new AbortController();
    const result = await importFile(
      variableClient({
        calls,
        routes: {
          [`PUT ${KEY_ROUTE}`]: putRoute("B", () => {
            setTimeout(() => controller.abort(), 0);
            return new Promise(() => {});
          }),
        },
      }),
      { abort: controller.signal },
    );

    expect(result.exitCode).toBe(130);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.ABORTED" },
      diagnostics: [
        {
          code: "VARIABLE.FILE_IMPORT_STOPPED",
          meta: { file: ".env", writtenKeys: ["A"], unconfirmedKey: "B" },
        },
      ],
    });
    expect(putKeys(calls)).toEqual(["A", "B"]);
  });
});

describe("inputs that cannot be combined", () => {
  it.each([
    [
      "add with KEY=VALUE and --file",
      ["add", "KEY=val", "--file", ".env", "--group", "staging"],
    ],
    [
      "update with KEY=VALUE and --file",
      ["update", "KEY=val", "--file", ".env", "--group", "staging"],
    ],
    [
      "group update with --equals and --starts-with",
      ["group", "update", "staging", "--equals", "qa", "--starts-with", "q"],
    ],
  ])("fail with VARIABLE.CONFLICTING_FLAGS before calling the API: %s", async (_name, args) => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS }),
    ).run(["project", "variable", ...args, "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.CONFLICTING_FLAGS" },
    });
    expect(calls).toEqual([]);
  });
});

describe("--group with a custom group's id", () => {
  it.each([
    ["add", ["add", "NEW_KEY=x"]],
    ["update", ["update", "API_URL=x"]],
    ["delete", ["delete", "API_URL", "--confirm", "API_URL"]],
  ])("%s reports the group's id and name, not the id as its name", async (_name, args) => {
    const result = await makeCli(
      variableClient({ groups: ALL_GROUPS, keys: { staging: ["API_URL"] } }),
    ).run(
      ["project", "variable", ...args, "--group", "vgrp_custom", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(printedResult(result.stdout).variableGroup).toEqual({
      id: "vgrp_custom",
      name: "staging",
    });
  });
});

describe("a rule type the CLI does not know", () => {
  it("shows the rule's type and value in group list", async () => {
    const result = await makeCli(
      variableClient({
        groups: [
          ...BUILT_IN_GROUPS,
          { ...CUSTOM_GROUP, rule: { type: "matches", value: "release-*" } },
        ],
      }),
    ).run(["project", "variable", "group", "list"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("staging\tcustom\tmatches release-*\t1\n");
  });
});

describe("list --branch lookups", () => {
  it("names the selected service, with its id, in the human fields", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          [`GET ${BRANCHES_ROUTE}`]: branchesRoute(MAIN_BRANCH),
          "GET /v1/services": () => page([{ id: "cps_api", name: "api" }]),
        },
      }),
    ).run(
      ["project", "variable", "list", "--branch", "main", "--service", "api"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(humanBlocks(result)).toContainEqual({
      kind: "fields",
      rows: [
        { label: "project", value: "Billing" },
        { label: "branch", value: "main" },
        { label: "project variable group", value: "production" },
        { label: "service", value: "api (cps_api)" },
      ],
    });
  });

  it("asks for the branch by its git name, and reports a 401 as VARIABLE.AUTH_ERROR with prisma auth login", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({
        calls,
        routes: {
          [`GET ${BRANCHES_ROUTE}`]: () =>
            apiFailure(401, "unauthorized", "Unauthorized"),
        },
      }),
    ).run(["project", "variable", "list", "--branch", "main", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(calls.find((c) => c.path === BRANCHES_ROUTE)?.init.params).toEqual({
      path: { projectId: "proj_1" },
      query: { gitName: "main" },
    });
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.AUTH_ERROR",
        nextActions: [{ kind: "run-command", command: "prisma auth login" }],
      },
    });
  });

  it("reads a group's keys by the group's id", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS, keys: { staging: ["A"] } }),
    ).run(["project", "variable", "list", "--group", "staging", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    expect(calls.find((c) => c.path === KEYS_ROUTE)?.init.params?.path).toEqual(
      { projectId: "proj_1", groupName: "vgrp_custom" },
    );
  });
});

/** A group route that answers the custom group once, then 404, as after
 *  another run deletes the group. */
function groupGoneAfterFirstRead(): Responder {
  let reads = 0;
  return (call) => {
    reads += 1;
    return reads === 1
      ? { data: { data: CUSTOM_GROUP } }
      : notFound("variable_group", call.init.params?.path?.groupName);
  };
}

describe("a group deleted after the command read it", () => {
  it.each([
    ["update", ["update", "API_URL=x"]],
    ["delete", ["delete", "API_URL", "--confirm", "API_URL"]],
  ])("%s reports VARIABLE.GROUP_NOT_FOUND, not a missing key", async (_name, args) => {
    const result = await makeCli(
      variableClient({
        groups: ALL_GROUPS,
        routes: { [`GET ${GROUP_ROUTE}`]: groupGoneAfterFirstRead() },
      }),
    ).run(["project", "variable", ...args, "--group", "staging", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_NOT_FOUND" },
    });
  });
});

describe("a --file import whose write a gateway answers with 504", () => {
  it("keeps VARIABLE.API_ERROR, and reports the key as maybe written", async () => {
    const calls: Call[] = [];
    const result = await importFile(
      variableClient({
        calls,
        routes: {
          [`PUT ${KEY_ROUTE}`]: putRoute("B", () => ({
            error: { error: { message: "Gateway Timeout" } },
            response: new Response(null, { status: 504 }),
          })),
        },
      }),
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.API_ERROR", meta: { status: 504 } },
      diagnostics: [
        {
          code: "VARIABLE.FILE_IMPORT_STOPPED",
          meta: { file: ".env", writtenKeys: ["A"], unconfirmedKey: "B" },
        },
      ],
    });
    expect(result.envelope?.diagnostics[0]?.meta).not.toHaveProperty(
      "failedKey",
    );
    expect(putKeys(calls)).toEqual(["A", "B"]);
  });
});
