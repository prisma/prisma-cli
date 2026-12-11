import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ManagementApiClient, StreamEvent } from "@prisma/cli-engine";
import { CliStructuredError } from "@prisma/cli-engine/protocol";
import { createTestCli, mintTestJwt } from "@prisma/cli-engine/testing";
import { describe, expect, it, onTestFinished } from "vitest";

import { projectVariableAddCommand } from "../src/commands/project/variable/add";
import { projectVariableDeleteCommand } from "../src/commands/project/variable/delete";
import { projectVariableGroupCreateCommand } from "../src/commands/project/variable/group-create";
import { projectVariableGroupDeleteCommand } from "../src/commands/project/variable/group-delete";
import { projectVariableGroupListCommand } from "../src/commands/project/variable/group-list";
import { projectVariableGroupUpdateCommand } from "../src/commands/project/variable/group-update";
import { projectVariableListCommand } from "../src/commands/project/variable/list";
import { projectVariableUpdateCommand } from "../src/commands/project/variable/update";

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

// The built-in groups are not stored: their id is their name.
const PRODUCTION_GROUP = {
  id: "production",
  type: "variable-group",
  url: "https://api.prisma.io/v1/variable-groups/production",
  projectId: "proj_1",
  name: "production",
  class: "production",
  builtIn: true,
  rule: null,
  ruleValue: null,
  matchedBranchIds: ["br_main"],
  createdAt: null,
  updatedAt: null,
};

const PREVIEW_GROUP = {
  id: "preview",
  type: "variable-group",
  url: "https://api.prisma.io/v1/variable-groups/preview",
  projectId: "proj_1",
  name: "preview",
  class: "preview",
  builtIn: true,
  rule: null,
  ruleValue: null,
  matchedBranchIds: ["br_1"],
  createdAt: null,
  updatedAt: null,
};

const CUSTOM_GROUP = {
  id: "vgrp_custom",
  type: "variable-group",
  url: "https://api.prisma.io/v1/variable-groups/vgrp_custom",
  projectId: "proj_1",
  name: "staging",
  class: "custom",
  builtIn: false,
  rule: "equals",
  ruleValue: "staging",
  matchedBranchIds: ["br_staging"],
  createdAt: "2024-01-01T00:00:00Z",
  updatedAt: "2024-01-01T00:00:00Z",
};

const BUILT_IN_GROUPS = [PRODUCTION_GROUP, PREVIEW_GROUP];
const ALL_GROUPS = [PRODUCTION_GROUP, PREVIEW_GROUP, CUSTOM_GROUP];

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
  readonly groups?: unknown[];
  readonly calls?: Call[];
  readonly routes?: Readonly<Record<string, Responder>>;
}

function variableClient(spec: VariableClientSpec = {}): ManagementApiClient {
  const page = { hasMore: false, nextCursor: null };

  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one fake answers every endpoint these tests call.
  const dispatch = (method: string, apiPath: string, init: Call["init"]) => {
    const call: Call = { method, path: apiPath, init: init ?? {} };
    spec.calls?.push(call);
    const route = spec.routes?.[`${method} ${apiPath}`];
    if (route) {
      return route(call);
    }

    if (method === "GET" && apiPath === "/v1/projects") {
      return { data: { data: PROJECTS } };
    }
    if (method === "GET" && apiPath === "/v1/variable-groups") {
      return { data: { data: spec.groups ?? BUILT_IN_GROUPS } };
    }
    if (
      method === "GET" &&
      apiPath === "/v1/variable-groups/{groupId}/variables"
    ) {
      return { data: { data: [], pagination: page } };
    }
    if (
      method === "POST" &&
      apiPath === "/v1/variable-groups/{groupId}/variables"
    ) {
      const body = init.body as Record<string, string>;
      const groupId = (init.params as { path?: { groupId?: string } })?.path
        ?.groupId;
      return {
        data: {
          data: {
            id: "envvar_new",
            key: body.key,
            groupId: groupId ?? "unknown",
            updatedAt: "2024-06-01T00:00:00Z",
          },
        },
      };
    }
    if (method === "POST" && apiPath === "/v1/variable-groups") {
      const body = init.body as Record<string, unknown>;
      return {
        data: {
          data: {
            id: "vgrp_new",
            type: "variable-group",
            url: "https://api.prisma.io/v1/variable-groups/vgrp_new",
            projectId: body.projectId,
            name: body.name,
            class: "custom",
            builtIn: false,
            rule: (body.rule as { type: string }).type,
            ruleValue: (body.rule as { value: string }).value,
            matchedBranchIds: [],
            createdAt: "2024-06-01T00:00:00Z",
            updatedAt: "2024-06-01T00:00:00Z",
          },
        },
      };
    }
    if (method === "DELETE") {
      return { response: new Response(null, { status: 204 }) };
    }
    return { data: { data: {} } };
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

function resultFrame(frames: ReadonlyArray<{ kind: string }>) {
  const frame = frames.at(-1);
  if (frame === undefined || frame.kind !== "result") {
    throw new Error("expected a terminal result frame");
  }
  return frame as Extract<StreamEvent, { kind: "result" }>;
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
    expect(resultFrame(result.json).envelope).toMatchObject({ ok: false });
    expect(JSON.stringify(resultFrame(result.json).envelope)).toContain("role");
  });

  it("rejects add without --group", async () => {
    const result = await makeCli(variableClient()).run(
      ["project", "variable", "add", "KEY=val", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(resultFrame(result.json).envelope).toMatchObject({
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
    expect(resultFrame(result.json).envelope).toMatchObject({ ok: false });
    expect(JSON.stringify(resultFrame(result.json).envelope)).toContain(
      "branch",
    );
  });
});

// ---------------------------------------------------------------------------
// variable add
// ---------------------------------------------------------------------------

describe("project variable add", () => {
  it("POSTs to /v1/variable-groups/{groupId}/variables with the group id in the path", async () => {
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

    const post = calls.find(
      (c) =>
        c.method === "POST" &&
        c.path === "/v1/variable-groups/{groupId}/variables",
    );
    expect(post?.init.params?.path).toMatchObject({ groupId: "production" });
    expect(post?.init.body).toMatchObject({
      projectId: "proj_1",
      key: "STRIPE_KEY",
      value: "sk_test_xxx",
    });
  });

  it("uses groupId=preview in the path for --group preview", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS }),
    ).run(["project", "variable", "add", "KEY=val", "--group", "preview"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    const post = calls.find(
      (c) =>
        c.method === "POST" &&
        c.path === "/v1/variable-groups/{groupId}/variables",
    );
    expect(post?.init.params?.path).toMatchObject({ groupId: "preview" });
  });

  it("uses the custom group's vgrp_ id in the path for --group <custom>", async () => {
    const calls: Call[] = [];
    await makeCli(variableClient({ calls, groups: ALL_GROUPS })).run(
      ["project", "variable", "add", "KEY=val", "--group", "staging"],
      { cwd: await pinnedCwd() },
    );

    const post = calls.find(
      (c) =>
        c.method === "POST" &&
        c.path === "/v1/variable-groups/{groupId}/variables",
    );
    expect(post?.init.params?.path).toMatchObject({ groupId: "vgrp_custom" });
  });

  it("fails when the group name does not exist", async () => {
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
    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_NOT_FOUND" },
    });
  });

  it("imports all variables from a dotenv file", async () => {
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
    const posts = calls.filter(
      (c) =>
        c.method === "POST" &&
        c.path === "/v1/variable-groups/{groupId}/variables",
    );
    expect(posts).toHaveLength(2);
    const keys = posts.map((c) => (c.init.body as { key: string }).key).sort();
    expect(keys).toEqual(["A", "B"]);
  });
});

// ---------------------------------------------------------------------------
// variable update
// ---------------------------------------------------------------------------

describe("project variable update", () => {
  it("PATCHes the matching variable by id via the group route", async () => {
    const existingVar = {
      id: "envvar_existing",
      key: "API_KEY",
      groupId: "production",
      updatedAt: "2024-01-01T00:00:00Z",
    };

    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({
        calls,
        routes: {
          "GET /v1/variable-groups/{groupId}/variables": () => ({
            data: {
              data: [existingVar],
              pagination: { hasMore: false, nextCursor: null },
            },
          }),
          "PATCH /v1/variable-groups/{groupId}/variables/{variableId}": (
            call,
          ) => ({
            data: {
              data: {
                id: "envvar_existing",
                key: "API_KEY",
                groupId: "production",
                updatedAt: "2024-06-01T00:00:00Z",
                ...(call.init.body as object),
              },
            },
          }),
        },
      }),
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

    const patch = calls.find(
      (c) =>
        c.method === "PATCH" &&
        c.path === "/v1/variable-groups/{groupId}/variables/{variableId}",
    );
    expect(patch?.init.params?.path).toMatchObject({
      groupId: "production",
      variableId: "envvar_existing",
    });
    expect(patch?.init.params?.query).toMatchObject({ projectId: "proj_1" });
    expect(patch?.init.body).toMatchObject({ value: "new_value" });
    const lookup = calls.find(
      (c) =>
        c.method === "GET" &&
        c.path === "/v1/variable-groups/{groupId}/variables",
    );
    expect(lookup?.init.params?.path).toMatchObject({ groupId: "production" });
    expect(lookup?.init.params?.query).toMatchObject({ projectId: "proj_1" });
  });

  it("updates file keys in the custom group, reading its keys by group id in the path", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "API_KEY=new_value\n", "utf8");
    const staging = {
      ...CUSTOM_GROUP,
      id: "vgrp_staging",
    };

    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({
        calls,
        groups: [...BUILT_IN_GROUPS, staging],
        routes: {
          "GET /v1/variable-groups/{groupId}/variables": () => ({
            data: {
              data: [
                {
                  id: "envvar_staging",
                  key: "API_KEY",
                  groupId: "vgrp_staging",
                },
              ],
              pagination: { hasMore: false, nextCursor: null },
            },
          }),
          "PATCH /v1/variable-groups/{groupId}/variables/{variableId}": () => ({
            data: {
              data: {
                id: "envvar_staging",
                key: "API_KEY",
                groupId: "vgrp_staging",
                updatedAt: "2024-06-01T00:00:00Z",
              },
            },
          }),
        },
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
    const lookup = calls.find(
      (c) =>
        c.method === "GET" &&
        c.path === "/v1/variable-groups/{groupId}/variables",
    );
    expect(lookup?.init.params?.path).toMatchObject({
      groupId: "vgrp_staging",
    });
    const patch = calls.find(
      (c) =>
        c.method === "PATCH" &&
        c.path === "/v1/variable-groups/{groupId}/variables/{variableId}",
    );
    expect(patch?.init.params?.path).toMatchObject({
      groupId: "vgrp_staging",
      variableId: "envvar_staging",
    });
  });

  it("fails with VARIABLE.NOT_FOUND when the variable does not exist in the group", async () => {
    const result = await makeCli(variableClient()).run(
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
    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.NOT_FOUND" },
    });
  });
});

// ---------------------------------------------------------------------------
// variable delete
// ---------------------------------------------------------------------------

describe("project variable delete", () => {
  it("DELETEs the matching variable by id via the group route", async () => {
    const existingVar = {
      id: "envvar_del",
      key: "OLD_KEY",
      groupId: "production",
    };

    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({
        calls,
        routes: {
          "GET /v1/variable-groups/{groupId}/variables": () => ({
            data: {
              data: [existingVar],
              pagination: { hasMore: false, nextCursor: null },
            },
          }),
          "DELETE /v1/variable-groups/{groupId}/variables/{variableId}":
            () => ({ response: new Response(null, { status: 204 }) }),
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
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);

    const del = calls.find(
      (c) =>
        c.method === "DELETE" &&
        c.path === "/v1/variable-groups/{groupId}/variables/{variableId}",
    );
    expect(del?.init.params?.path).toMatchObject({
      groupId: "production",
      variableId: "envvar_del",
    });
    expect(del?.init.params?.query).toMatchObject({ projectId: "proj_1" });
  });

  it("fails with VARIABLE.NOT_FOUND when the variable does not exist", async () => {
    const result = await makeCli(variableClient()).run(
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
    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.NOT_FOUND" },
    });
  });
});

// ---------------------------------------------------------------------------
// variable list
// ---------------------------------------------------------------------------

describe("project variable list", () => {
  it("lists each group with its keys and ids", async () => {
    const result = await makeCli(
      variableClient({
        groups: ALL_GROUPS,
        routes: {
          "GET /v1/variable-groups/{groupId}/variables": (call) => {
            const groupId = (call.init.params?.path as { groupId?: string })
              ?.groupId;
            if (groupId === "production") {
              return {
                data: {
                  data: [
                    {
                      id: "envvar_1",
                      key: "STRIPE_KEY",
                      groupId: "production",
                      updatedAt: "2024-01-01T00:00:00Z",
                    },
                  ],
                  pagination: { hasMore: false, nextCursor: null },
                },
              };
            }
            return {
              data: {
                data: [],
                pagination: { hasMore: false, nextCursor: null },
              },
            };
          },
        },
      }),
    ).run(["project", "variable", "list", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    const envelope = resultFrame(result.json).envelope as {
      ok: boolean;
      result: {
        groups: Array<{
          group: { name: string };
          variables: Array<{ key: string; id: string }>;
        }>;
      };
    };
    expect(envelope.ok).toBe(true);
    const prodGroup = envelope.result.groups.find(
      (g) => g.group.name === "production",
    );
    expect(prodGroup?.variables).toMatchObject([
      { key: "STRIPE_KEY", id: "envvar_1" },
    ]);
  });
});

describe("project variable list --branch", () => {
  it("labels overrides and marks managed-by-system keys", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          "GET /v1/projects/{projectId}/branches": () => ({
            data: {
              data: [
                {
                  id: "br_feature",
                  gitName: "feature/foo",
                  role: "preview",
                  isDefault: false,
                },
              ],
              pagination: { hasMore: false, nextCursor: null },
            },
          }),
          "GET /v1/projects/{projectId}/resolved-variables": () => ({
            data: {
              data: {
                group: { id: "preview", name: "preview", class: "preview" },
                variables: [
                  {
                    key: "API_URL",
                    updatedAt: "2024-01-01T00:00:00Z",
                    isManagedBySystem: false,
                    source: {
                      type: "group",
                      groupId: "preview",
                      groupName: "preview",
                      groupClass: "preview",
                    },
                  },
                  {
                    key: "COMPOSER_DATABASE_URL",
                    updatedAt: "2024-01-01T00:00:00Z",
                    isManagedBySystem: true,
                    source: {
                      type: "group",
                      groupId: "preview",
                      groupName: "preview",
                      groupClass: "preview",
                    },
                  },
                  {
                    key: "OLD_FLAG",
                    updatedAt: "2024-01-01T00:00:00Z",
                    isManagedBySystem: false,
                    source: { type: "override" },
                  },
                ],
              },
            },
          }),
        },
      }),
    ).run(["project", "variable", "list", "--branch", "feature/foo"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    const presented = result.presented as
      | { presentation: { human: Array<{ kind: string }> } }
      | undefined;
    const human = presented?.presentation.human ?? [];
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

    const presented = result.presented as
      | { presentation: { human: Array<{ kind: string }> } }
      | undefined;
    const human = presented?.presentation.human ?? [];

    expect(human).toContainEqual({
      kind: "table",
      columns: ["name", "type", "rule", "branches"],
      rows: expect.arrayContaining([
        ["production", "production", "production branch", "1"],
        ["preview", "preview", "branches no custom group claims", "1"],
        ["staging", "custom", "= staging", "1"],
      ]),
    });
  });

  it("marks the built-in groups in JSON output", async () => {
    const result = await makeCli(variableClient({ groups: ALL_GROUPS })).run(
      ["project", "variable", "group", "list", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: true,
      result: {
        groups: [
          { id: "production", builtIn: true },
          { id: "preview", builtIn: true },
          { id: "vgrp_custom", builtIn: false },
        ],
      },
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
    const presented = result.presented as
      | { presentation: { human: Array<{ kind: string; text?: string }> } }
      | undefined;
    const human = presented?.presentation.human ?? [];
    expect(human).toContainEqual(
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
  it("POSTs an equals rule to /v1/variable-groups", async () => {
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
      (c) => c.method === "POST" && c.path === "/v1/variable-groups",
    );
    expect(post?.init.body).toMatchObject({
      projectId: "proj_1",
      name: "staging",
      rule: { type: "equals", value: "staging" },
    });
  });

  it("POSTs a startsWith rule when --starts-with is given", async () => {
    const calls: Call[] = [];
    await makeCli(variableClient({ calls })).run(
      [
        "project",
        "variable",
        "group",
        "create",
        "features",
        "--starts-with",
        "feat/",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    const post = calls.find(
      (c) => c.method === "POST" && c.path === "/v1/variable-groups",
    );
    expect(post?.init.body).toMatchObject({
      rule: { type: "startsWith", value: "feat/" },
    });
  });

  it("fails when neither --equals nor --starts-with is given", async () => {
    const result = await makeCli(variableClient()).run(
      ["project", "variable", "group", "create", "staging", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(resultFrame(result.json).envelope).toMatchObject({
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
    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_RULE_CONFLICT" },
    });
  });
});

describe("project variable group update", () => {
  it("PATCHes a custom group by its vgrp_ id", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({
        calls,
        groups: ALL_GROUPS,
        routes: {
          "PATCH /v1/variable-groups/{groupId}": () => ({
            data: {
              data: { ...CUSTOM_GROUP, rule: "startsWith", ruleValue: "stg/" },
            },
          }),
        },
      }),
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
    const patch = calls.find((c) => c.method === "PATCH");
    expect(patch?.init.params?.path).toMatchObject({ groupId: "vgrp_custom" });
    expect(patch?.init.body).toEqual({
      rule: { type: "startsWith", value: "stg/" },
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
    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.BUILTIN_GROUP_UPDATE" },
    });
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// variable group delete
// ---------------------------------------------------------------------------

describe("project variable group delete", () => {
  it("DELETEs the group by id when --confirm is passed", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({
        calls,
        groups: ALL_GROUPS,
        routes: {
          "GET /v1/variable-groups": () => ({
            data: { data: ALL_GROUPS },
          }),
          "DELETE /v1/variable-groups/{groupId}": () => ({
            response: new Response(null, { status: 204 }),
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

    expect(result.exitCode).toBe(0);

    const del = calls.find(
      (c) =>
        c.method === "DELETE" && c.path === "/v1/variable-groups/{groupId}",
    );
    expect(del?.init.params?.path).toMatchObject({ groupId: "vgrp_custom" });
  });

  it("rejects deletion of the built-in preview group without calling DELETE", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({ calls, groups: ALL_GROUPS }),
    ).run(
      [
        "project",
        "variable",
        "group",
        "delete",
        "preview",
        "--confirm",
        "preview",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.BUILTIN_GROUP_DELETE" },
    });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("rejects deletion of the built-in production group", async () => {
    const result = await makeCli(
      variableClient({ groups: BUILT_IN_GROUPS }),
    ).run(
      [
        "project",
        "variable",
        "group",
        "delete",
        "production",
        "--confirm",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.BUILTIN_GROUP_DELETE" },
    });
  });

  it("requires explicit consent when --confirm is omitted in non-interactive mode", async () => {
    const result = await makeCli(variableClient({ groups: ALL_GROUPS })).run(
      ["project", "variable", "group", "delete", "staging", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
  });

  it("exits 3 when the consent prompt is cancelled interactively", async () => {
    const result = await makeCli(
      variableClient({
        groups: ALL_GROUPS,
        routes: {
          "GET /v1/variable-groups": () => ({
            data: { data: ALL_GROUPS },
          }),
        },
      }),
    ).run(["project", "variable", "group", "delete", "staging", "--json"], {
      cwd: await pinnedCwd(),
      stdin: "",
      isTty: { stdin: true, stdout: true },
    });

    expect(result.exitCode).toBe(3);
    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.PROMPT_CANCELLED" },
    });
  });
});

// ---------------------------------------------------------------------------
// Checks before writing, file imports, and list filters
// ---------------------------------------------------------------------------

function groupRows(
  rows: Array<{ id: string; key: string }>,
  groupId = "production",
): Responder {
  return () => ({
    data: {
      data: rows.map((row) => ({
        ...row,
        groupId,
        updatedAt: "2024-01-01T00:00:00Z",
      })),
      pagination: { hasMore: false, nextCursor: null },
    },
  });
}

describe("project variable writes check the group first", () => {
  it("add fails with VARIABLE.ALREADY_EXISTS and writes nothing when the key exists", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({
        calls,
        routes: {
          "GET /v1/variable-groups/{groupId}/variables": groupRows([
            { id: "envvar_1", key: "API_KEY" },
          ]),
        },
      }),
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

    expect(result.exitCode).not.toBe(0);
    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.ALREADY_EXISTS", meta: { keys: ["API_KEY"] } },
    });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("add --file names every existing key and writes nothing", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "NEW=1\nA=2\nB=3\n", "utf8");
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({
        calls,
        routes: {
          "GET /v1/variable-groups/{groupId}/variables": groupRows([
            { id: "envvar_a", key: "A" },
            { id: "envvar_b", key: "B" },
          ]),
        },
      }),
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

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.ALREADY_EXISTS", meta: { keys: ["A", "B"] } },
    });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("update --file fails with VARIABLE.NOT_FOUND and writes nothing when a key is missing", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\nMISSING=2\n", "utf8");
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({
        calls,
        routes: {
          "GET /v1/variable-groups/{groupId}/variables": groupRows([
            { id: "envvar_a", key: "A" },
          ]),
        },
      }),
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

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.NOT_FOUND", meta: { keys: ["MISSING"] } },
    });
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });

  it("add --file reports the keys written before a failed write", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\nB=2\nC=3\n", "utf8");
    const result = await makeCli(
      variableClient({
        routes: {
          "POST /v1/variable-groups/{groupId}/variables": (call) => {
            const key = (call.init.body as { key: string }).key;
            if (key === "B") {
              return {
                error: { error: { message: "boom" } },
                response: new Response(null, { status: 500 }),
              };
            }
            return {
              data: {
                data: {
                  id: `ev_${key}`,
                  key,
                  groupId: "production",
                  updatedAt: "2024-06-01",
                },
              },
            };
          },
        },
      }),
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

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.FILE_APPLY_FAILED",
        meta: { file: ".env", failedKey: "B", writtenKeys: ["A"] },
      },
    });
  });

  it("add --file prints each written key and id on stdout", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\nB=2\n", "utf8");
    const result = await makeCli(variableClient()).run(
      ["project", "variable", "add", "--file", ".env", "--group", "production"],
      { cwd },
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("A\tenvvar_new\nB\tenvvar_new\n");
  });

  it("rejects a key that starts with a digit with VARIABLE.USAGE_ERROR", async () => {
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

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.USAGE_ERROR",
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
    const post = calls.find((c) => c.method === "POST");
    expect(post?.init.body).toMatchObject({
      key: "API_URL",
      value: "https://api.example",
    });
  });
});

describe("project variable list filters", () => {
  const rows: Responder = (call) => {
    const groupId = (call.init.params?.path as { groupId?: string })?.groupId;
    return groupRows(
      groupId === "production" ? [{ id: "envvar_1", key: "STRIPE_KEY" }] : [],
      groupId ?? "production",
    )(call);
  };

  it("--group production lists only the production group", async () => {
    const result = await makeCli(
      variableClient({
        groups: ALL_GROUPS,
        routes: { "GET /v1/variable-groups/{groupId}/variables": rows },
      }),
    ).run(["project", "variable", "list", "--group", "production"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("production\tSTRIPE_KEY\tenvvar_1\n");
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

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.CONFLICTING_FLAGS" },
    });
  });

  it("fails with VARIABLE.GROUP_NOT_FOUND for an unknown --group", async () => {
    const result = await makeCli(variableClient()).run(
      ["project", "variable", "list", "--group", "nope", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_NOT_FOUND" },
    });
  });

  it("fails with VARIABLE.BRANCH_NOT_FOUND for an unknown --branch", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          "GET /v1/projects/{projectId}/branches": () => ({
            data: {
              data: [],
              pagination: { hasMore: false, nextCursor: null },
            },
          }),
        },
      }),
    ).run(["project", "variable", "list", "--branch", "ghost", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.BRANCH_NOT_FOUND" },
    });
  });

  it("resolves --service by name and passes the svc_ id to resolved-variables", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      variableClient({
        calls,
        routes: {
          "GET /v1/projects/{projectId}/branches": () => ({
            data: {
              data: [
                {
                  id: "br_main",
                  gitName: "main",
                  role: "production",
                  isDefault: true,
                },
              ],
              pagination: { hasMore: false, nextCursor: null },
            },
          }),
          "GET /v1/services": () => ({
            data: {
              data: [{ id: "cps_api", name: "api" }],
              pagination: { hasMore: false, nextCursor: null },
            },
          }),
          "GET /v1/projects/{projectId}/resolved-variables": () => ({
            data: {
              data: {
                group: {
                  id: "production",
                  name: "production",
                  class: "production",
                },
                variables: [],
              },
            },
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

    expect(result.exitCode).toBe(0);
    const resolvedCall = calls.find(
      (c) => c.path === "/v1/projects/{projectId}/resolved-variables",
    );
    expect(resolvedCall?.init.params?.query).toMatchObject({
      serviceId: "cps_api",
    });
  });

  it("resolves a cps_ id through the branch's service list", async () => {
    const calls: Call[] = [];
    await makeCli(
      variableClient({
        calls,
        routes: {
          "GET /v1/services": () => ({
            data: {
              data: [{ id: "cps_api123", name: "api" }],
              pagination: { hasMore: false, nextCursor: null },
            },
          }),
          "GET /v1/projects/{projectId}/branches": () => ({
            data: {
              data: [
                {
                  id: "br_main",
                  gitName: "main",
                  role: "production",
                  isDefault: true,
                },
              ],
              pagination: { hasMore: false, nextCursor: null },
            },
          }),
          "GET /v1/projects/{projectId}/resolved-variables": () => ({
            data: {
              data: {
                group: {
                  id: "production",
                  name: "production",
                  class: "production",
                },
                variables: [],
              },
            },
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
        "cps_api123",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(calls.some((c) => c.path === "/v1/services")).toBe(true);
    const resolvedCall = calls.find(
      (c) => c.path === "/v1/projects/{projectId}/resolved-variables",
    );
    expect(resolvedCall?.init.params?.query).toMatchObject({
      serviceId: "cps_api123",
    });
  });

  it("fails with VARIABLE.SERVICE_NOT_FOUND when no service matches the name", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          "GET /v1/projects/{projectId}/branches": () => ({
            data: {
              data: [
                {
                  id: "br_main",
                  gitName: "main",
                  role: "production",
                  isDefault: true,
                },
              ],
              pagination: { hasMore: false, nextCursor: null },
            },
          }),
          "GET /v1/services": () => ({
            data: {
              data: [{ id: "cps_other", name: "other" }],
              pagination: { hasMore: false, nextCursor: null },
            },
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

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.SERVICE_NOT_FOUND" },
    });
  });

  it("fails with VARIABLE.API_ERROR when the services API call fails", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          "GET /v1/projects/{projectId}/branches": () => ({
            data: {
              data: [
                {
                  id: "br_main",
                  gitName: "main",
                  role: "production",
                  isDefault: true,
                },
              ],
              pagination: { hasMore: false, nextCursor: null },
            },
          }),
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

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.API_ERROR" },
    });
  });

  it("fails with VARIABLE.USAGE_ERROR when multiple services share the same name", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          "GET /v1/projects/{projectId}/branches": () => ({
            data: {
              data: [
                {
                  id: "br_main",
                  gitName: "main",
                  role: "production",
                  isDefault: true,
                },
              ],
              pagination: { hasMore: false, nextCursor: null },
            },
          }),
          "GET /v1/services": () => ({
            data: {
              data: [
                { id: "cps_api1", name: "api" },
                { id: "cps_api2", name: "api" },
              ],
              pagination: { hasMore: false, nextCursor: null },
            },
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

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.USAGE_ERROR" },
    });
  });

  it("omits serviceId from resolved-variables query when --service is not given", async () => {
    const calls: Call[] = [];
    await makeCli(
      variableClient({
        calls,
        routes: {
          "GET /v1/projects/{projectId}/branches": () => ({
            data: {
              data: [
                {
                  id: "br_main",
                  gitName: "main",
                  role: "production",
                  isDefault: true,
                },
              ],
              pagination: { hasMore: false, nextCursor: null },
            },
          }),
          "GET /v1/projects/{projectId}/resolved-variables": () => ({
            data: {
              data: {
                group: {
                  id: "production",
                  name: "production",
                  class: "production",
                },
                variables: [],
              },
            },
          }),
        },
      }),
    ).run(["project", "variable", "list", "--branch", "main", "--json"], {
      cwd: await pinnedCwd(),
    });

    const resolvedCall = calls.find(
      (c) => c.path === "/v1/projects/{projectId}/resolved-variables",
    );
    expect(resolvedCall).toBeDefined();
    expect(
      (resolvedCall?.init.params?.query as Record<string, unknown>)?.serviceId,
    ).toBeUndefined();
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
          "POST /v1/variable-groups": () => ({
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

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.AUTH_ERROR", meta: { status: 401 } },
    });
  });

  it("maps a 403 permission-denied from group-create to VARIABLE.GROUPS_NOT_ENABLED", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          "POST /v1/variable-groups": () => ({
            error: {
              error: {
                code: "permission-denied",
                message: "Variable groups are not enabled for this workspace",
              },
            },
            response: new Response(null, { status: 403 }),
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

    const envelope = resultFrame(result.json).envelope;
    expect(envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUPS_NOT_ENABLED" },
    });
    if (envelope.ok) {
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
          "POST /v1/variable-groups": () => ({
            error: {
              error: {
                code: "client-error",
                message: "A group with this name already exists.",
              },
            },
            response: new Response(null, { status: 409 }),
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

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_ALREADY_EXISTS" },
    });
  });

  it("maps 409 quota-exceeded from group-create to VARIABLE.GROUP_LIMIT", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          "POST /v1/variable-groups": () => ({
            error: {
              error: {
                code: "quota-exceeded",
                message: "Project has reached the group quota.",
              },
            },
            response: new Response(null, { status: 409 }),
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

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_LIMIT" },
    });
  });

  it("maps 409 from group update to VARIABLE.GROUP_ALREADY_EXISTS", async () => {
    const result = await makeCli(
      variableClient({
        groups: ALL_GROUPS,
        routes: {
          "PATCH /v1/variable-groups/{groupId}": () => ({
            error: {
              error: {
                code: "client-error",
                message: "A group with this name already exists.",
              },
            },
            response: new Response(null, { status: 409 }),
          }),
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

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_ALREADY_EXISTS" },
    });
  });

  it("rejects an invalid group name before calling the API", async () => {
    const calls: Call[] = [];
    const result = await makeCli(variableClient({ calls })).run(
      [
        "project",
        "variable",
        "group",
        "create",
        "INVALID_NAME",
        "--equals",
        "staging",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_INVALID_NAME" },
    });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it.each([
    ["leading separator", "/qa"],
    ["trailing separator", "qa-"],
    ["double separator", "qa--1"],
  ])("rejects group name with %s before calling the API", async (_desc, name) => {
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
    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.GROUP_INVALID_NAME" },
    });
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
});

describe("paginated variable list", () => {
  it("collects all pages of variables in a group", async () => {
    const cursors: unknown[] = [];
    const result = await makeCli(
      variableClient({
        routes: {
          "GET /v1/variable-groups/{groupId}/variables": (call) => {
            const cursor = call.init.params?.query?.cursor;
            cursors.push(cursor);
            if (cursor === undefined && cursors.length === 1) {
              return {
                data: {
                  data: [
                    {
                      id: "v1",
                      key: "FIRST",
                      groupId: "production",
                      updatedAt: "2024-01-01T00:00:00Z",
                    },
                  ],
                  pagination: { hasMore: true, nextCursor: "cursor_2" },
                },
              };
            }
            if (cursor !== "cursor_2") {
              throw new Error(`unexpected cursor: ${String(cursor)}`);
            }
            return {
              data: {
                data: [
                  {
                    id: "v2",
                    key: "SECOND",
                    groupId: "production",
                    updatedAt: "2024-01-02T00:00:00Z",
                  },
                ],
                pagination: { hasMore: false, nextCursor: null },
              },
            };
          },
        },
      }),
    ).run(["project", "variable", "list", "--group", "production", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    const envelope = resultFrame(result.json).envelope as {
      ok: boolean;
      result?: { groups: Array<{ variables: Array<{ key: string }> }> };
    };
    if (!envelope.result) {
      throw new Error("expected ok result with data");
    }
    const keys = envelope.result.groups.flatMap((g) =>
      g.variables.map((v) => v.key),
    );
    expect(keys).toContain("FIRST");
    expect(keys).toContain("SECOND");
    expect(cursors).toEqual([undefined, "cursor_2"]);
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
          "GET /v1/projects/{projectId}/branches": () => ({
            data: {
              data: [
                {
                  id: "br_main",
                  gitName: "main",
                  role: "production",
                  isDefault: true,
                },
              ],
              pagination: { hasMore: false, nextCursor: null },
            },
          }),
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
            return {
              data: {
                data: [{ id: "cps_api", name: "api" }],
                pagination: { hasMore: false, nextCursor: null },
              },
            };
          },
          "GET /v1/projects/{projectId}/resolved-variables": () => ({
            data: {
              data: {
                group: {
                  id: "production",
                  name: "production",
                  class: "production",
                },
                variables: [],
              },
            },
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

    expect(cursors).toEqual([undefined, "cursor_2"]);
    const resolvedCall = calls.find(
      (c) => c.path === "/v1/projects/{projectId}/resolved-variables",
    );
    expect(resolvedCall?.init.params?.query).toMatchObject({
      serviceId: "cps_api",
    });
  });
});

describe("errors the API client raises", () => {
  it("passes a structured error from the API client through unchanged", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          "GET /v1/variable-groups": () => {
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

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });

  it("reports a cancelled request as CLI.ABORTED", async () => {
    const controller = new AbortController();
    const result = await makeCli(
      variableClient({
        routes: {
          "GET /v1/variable-groups": () => {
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

  it("names the keys a cancelled --file import already wrote", async () => {
    const controller = new AbortController();
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\nB=2\nC=3\n", "utf8");
    const result = await makeCli(
      variableClient({
        routes: {
          "POST /v1/variable-groups/{groupId}/variables": (call) => {
            const key = (call.init.body as { key: string }).key;
            if (key === "B") {
              controller.abort();
              throw new DOMException(
                "The operation was aborted.",
                "AbortError",
              );
            }
            return {
              data: {
                data: {
                  id: `ev_${key}`,
                  key,
                  groupId: "production",
                  updatedAt: "2024-06-01",
                },
              },
            };
          },
        },
      }),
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
      { cwd, abort: controller.signal },
    );

    expect(result.exitCode).toBe(130);
    expect(result.events).toContainEqual({
      kind: "message",
      severity: "warn",
      text: 'Cancelled. These keys from ".env" were written before the cancellation: A.',
    });
  });

  it("fails a group delete that the API answers with an empty error", async () => {
    const result = await makeCli(
      variableClient({
        groups: ALL_GROUPS,
        routes: {
          "DELETE /v1/variable-groups/{groupId}": () => ({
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

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.API_ERROR", meta: { status: 500 } },
    });
  });

  it("fails a variable delete that the API answers with an empty error", async () => {
    const result = await makeCli(
      variableClient({
        routes: {
          "GET /v1/variable-groups/{groupId}/variables": () => ({
            data: {
              data: [
                {
                  id: "envvar_old",
                  key: "OLD_KEY",
                  groupId: "production",
                  updatedAt: "2024-01-01T00:00:00Z",
                },
              ],
              pagination: { hasMore: false, nextCursor: null },
            },
          }),
          "DELETE /v1/variable-groups/{groupId}/variables/{variableId}":
            () => ({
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
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: { code: "VARIABLE.API_ERROR", meta: { status: 500 } },
    });
  });
});

describe("dotenv files the key scan cannot fully read", () => {
  it.each([
    ["a quoted value that ends with a backslash", 'A="x\\"\nB=2\n', "B"],
    ["a KEY: value line", "FOO: bar\nA=1\n", "FOO"],
  ])("refuses %s and writes nothing", async (_name, contents, missing) => {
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

    expect(resultFrame(result.json).envelope).toMatchObject({
      ok: false,
      error: {
        code: "VARIABLE.USAGE_ERROR",
        summary: 'Could not read every key in ".env"',
      },
    });
    expect(JSON.stringify(resultFrame(result.json).envelope)).toContain(
      `${missing} could not be matched`,
    );
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });
});
