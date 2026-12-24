import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  credentialsRequiredError,
  type ManagementApiClient,
} from "@prisma/cli-engine";
import { CliStructuredError } from "@prisma/cli-engine/protocol";
import { createTestCli, mintTestJwt } from "@prisma/cli-engine/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  RecipientSessionInvalidError,
  resolveRecipientWorkspaceSession,
} from "../src/auth/recipient";
import { WorkspaceSelectionError } from "../src/auth/token-storage";
import { projectCreateCommand } from "../src/commands/project/create";
import { projectDeleteCommand } from "../src/commands/project/delete";
import { projectEnvAddCommand } from "../src/commands/project/env-add";
import { projectEnvDeleteCommand } from "../src/commands/project/env-delete";
import { projectEnvListCommand } from "../src/commands/project/env-list";
import { envDeprecationDiagnostic } from "../src/commands/project/env-shared";
import { projectEnvUpdateCommand } from "../src/commands/project/env-update";
import { projectLinkCommand } from "../src/commands/project/link";
import { projectListCommand } from "../src/commands/project/list";
import { projectRenameCommand } from "../src/commands/project/rename";
import { projectShowCommand } from "../src/commands/project/show";
import { projectTransferCommand } from "../src/commands/project/transfer";
import { resolveActiveWorkspace } from "../src/commands/resources-shared/workspace";
import { printedResult } from "./helpers/printed-result";

vi.mock("../src/auth/recipient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/auth/recipient")>()),
  resolveRecipientWorkspaceSession: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(resolveRecipientWorkspaceSession).mockReset();
});

/**
 * The two ids one workspace has. A credential's `workspace_id` claim
 * carries the bare form; the management API answers with the same id
 * behind a `wksp_` prefix. Fixtures that used one string for both could
 * not see the mismatch that made `project list` report "No projects
 * found." for a workspace full of projects.
 */
const WORKSPACE_ID = "ws_1";
const API_WORKSPACE_ID = `wksp_${WORKSPACE_ID}`;

const ACME_SESSION = {
  workspaceId: "ws_1",
  workspaceName: "Acme Inc",
  credential: {
    token: mintTestJwt({ sub: "usr_1", workspace_id: "ws_1" }),
    refreshToken: undefined,
    expiresAt: undefined,
  },
};

/** What `/v1/projects` returns for a credential: the projects of the one
 *  workspace that credential names. It does not return other
 *  workspaces' projects, and a fixture that pretends otherwise invites
 *  client-side filtering to handle a case the API never produces. */
const API_PROJECTS = [
  {
    id: "proj_1",
    name: "Billing",
    defaultRegion: "us-east-1",
    workspace: { id: API_WORKSPACE_ID, name: "Acme Inc" },
  },
  {
    id: "proj_2",
    name: "Storefront",
    defaultRegion: null,
    workspace: { id: API_WORKSPACE_ID, name: "Acme Inc" },
  },
];

interface FakeClientSpec {
  projects?: unknown[];
  get?: (path: string, init: unknown) => unknown;
  post?: (path: string, init: unknown) => unknown;
  patch?: (path: string, init: unknown) => unknown;
  del?: (path: string, init: unknown) => unknown;
}

function apiFailure(status: number, body?: unknown) {
  return {
    error: body ?? { error: { message: "boom" } },
    response: new Response(null, { status }),
  };
}

function fakeClient(spec: FakeClientSpec = {}): ManagementApiClient {
  return {
    GET: async (apiPath: string, init: unknown) =>
      spec.get?.(apiPath, init) ?? {
        data: { data: spec.projects ?? API_PROJECTS },
      },
    POST: async (apiPath: string, init: unknown) =>
      spec.post ? spec.post(apiPath, init) : { data: { data: {} } },
    PATCH: async (apiPath: string, init: unknown) =>
      spec.patch ? spec.patch(apiPath, init) : { data: { data: {} } },
    DELETE: async (apiPath: string, init: unknown) =>
      spec.del ? spec.del(apiPath, init) : { data: { data: {} } },
  } as unknown as ManagementApiClient;
}

function makeCli(client: ManagementApiClient, signedIn = true) {
  return createTestCli({
    commands: {
      "project list": projectListCommand,
      "project show": projectShowCommand,
      "project create": projectCreateCommand,
      "project link": projectLinkCommand,
      "project rename": projectRenameCommand,
      "project delete": projectDeleteCommand,
      "project transfer": projectTransferCommand,
      "project env add": projectEnvAddCommand,
      "project env update": projectEnvUpdateCommand,
      "project env list": projectEnvListCommand,
      "project env delete": projectEnvDeleteCommand,
    },
    groups: {
      project: { brief: "Manage and inspect your Prisma projects" },
      "project env": {
        brief: "Manage environment variables for the active project",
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

async function tempCwd(pin?: { workspaceId: string; projectId: string }) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "project-test-"));
  if (pin) {
    await mkdir(path.join(cwd, ".prisma"), { recursive: true });
    await writeFile(
      path.join(cwd, ".prisma", "local.json"),
      `${JSON.stringify(pin, null, 2)}\n`,
      "utf8",
    );
  }
  return cwd;
}

function blocks(presented: unknown) {
  const value = presented as
    | { presentation: { human: Array<{ kind: string }> } }
    | undefined;
  return value?.presentation.human ?? [];
}

describe("prisma project list", () => {
  it("lists the workspace projects and reports the linked binding", async () => {
    const cwd = await tempCwd({ workspaceId: "ws_1", projectId: "proj_1" });
    const result = await makeCli(fakeClient()).run(["project", "list"], {
      cwd,
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(result.presented?.data).toMatchObject({
      workspace: { id: WORKSPACE_ID, name: "Acme Inc" },
      localBinding: { status: "linked" },
      projects: [
        { id: "proj_1", name: "Billing", defaultRegion: "us-east-1" },
        { id: "proj_2", name: "Storefront" },
      ],
    });
    expect(
      blocks(result.presented).find((block) => block.kind === "table"),
    ).toEqual({
      kind: "table",
      columns: ["name", "id", "region"],
      rows: [
        ["Billing", "proj_1", "us-east-1"],
        ["Storefront", "proj_2", ""],
      ],
    });
    // stdout carries the values, not the table's "none" placeholder.
    expect(result.presented?.presentation.stdout).toEqual([
      "Billing\tproj_1\tus-east-1",
      "Storefront\tproj_2\t",
    ]);
    expect(result.presented?.presentation.next).toEqual([]);
  });

  it("suggests project setup when the directory is not linked", async () => {
    const cwd = await tempCwd();
    const result = await makeCli(fakeClient()).run(["project", "list"], {
      cwd,
    });

    expect(result.presented?.data).toMatchObject({
      localBinding: { status: "not-linked" },
    });
    expect(result.presented?.presentation.next).toEqual([
      {
        kind: "user-choice",
        label:
          "Ask the user whether to link an existing Project or create a new one",
        commands: ["prisma project list", "prisma project link <id-or-name>"],
        reason:
          "This directory is not linked to a Prisma Project. Project list shows available Projects, but none is selected for this directory.",
      },
      {
        kind: "run-command",
        label: "Link the chosen Project",
        command: "prisma project link <id-or-name>",
        reason:
          "Linking writes the durable local Project binding for this directory.",
      },
      {
        kind: "run-command",
        label: "Create and link a new Project",
        command: "prisma project create <name>",
        reason:
          "Use this when the user wants a new Prisma Project instead of an existing one.",
      },
    ]);
  });

  it("reports an invalid binding when the pinned project is not one the API returned", async () => {
    const cwd = await tempCwd({ workspaceId: "ws_1", projectId: "proj_gone" });
    const result = await makeCli(fakeClient()).run(["project", "list"], {
      cwd,
    });

    expect(result.presented?.data).toMatchObject({
      localBinding: { status: "invalid" },
    });
    expect(result.presented?.presentation.next?.[0]?.reason).toBe(
      "This directory has an invalid local Project binding. Ask the user which Prisma Project to link before running Project-scoped commands.",
    );
  });

  /** The pin records whichever workspace-id form the CLI held when it
   *  was written — Prisma 7 wrote the API's `wksp_`-prefixed id, Prisma 8 writes the
   *  credential's bare one. Neither may turn a working link into an
   *  invalid one, so the binding is judged only by whether the pinned
   *  project is among those the API returned. */
  it("stays linked when the pin records the workspace id in another form", async () => {
    const cwd = await tempCwd({ workspaceId: "wksp_1", projectId: "proj_1" });
    const result = await makeCli(fakeClient()).run(["project", "list"], {
      cwd,
    });

    expect(result.presented?.data).toMatchObject({
      localBinding: { status: "linked" },
    });
  });

  it("renders an empty-state list block when the workspace has no projects", async () => {
    const cwd = await tempCwd();
    const result = await makeCli(fakeClient({ projects: [] })).run(
      ["project", "list"],
      { cwd, isTty: { stdout: true } },
    );

    expect(blocks(result.presented)).toContainEqual({
      kind: "summary",
      status: "info",
      text: "No projects found.",
    });
    expect(result.presented?.presentation.stdout).toEqual([]);
  });

  /** A rejected request must not look like an empty workspace.
   *  `listRealWorkspaceProjects` used to read only `data` from the SDK
   *  response, so a refusal became an empty list and a successful run —
   *  `project list` printed "No projects found." and exited 0 while the
   *  API was turning it down. Every command that resolves a project by
   *  name reads through that function too. */
  it("surfaces a rejected projects request instead of an empty list", async () => {
    const cwd = await tempCwd({ workspaceId: "ws_1", projectId: "proj_1" });
    const result = await makeCli(
      fakeClient({
        get: () => apiFailure(403, { error: { code: "forbidden" } }),
      }),
    ).run(["project", "list", "--json"], { cwd });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.API_ERROR",
        summary: "Failed to list projects",
        // The API's own code is data, never the error code: a code the
        // registry does not list is a code no caller can branch on.
        meta: { status: 403, apiCode: "forbidden" },
      },
    });
  });

  it("serializes the legacy list envelope in json mode", async () => {
    const cwd = await tempCwd({ workspaceId: "ws_1", projectId: "proj_1" });
    const result = await makeCli(fakeClient()).run(
      ["project", "list", "--json"],
      { cwd },
    );

    printedResult(result.stdout);
    const frame = result.envelope;
    expect(frame).toMatchObject({
      ok: true,
      commandId: "project.list",
      result: {
        context: { workspace: { id: "ws_1", name: "Acme Inc" } },
        items: [
          { name: "Billing", id: "proj_1", defaultRegion: "us-east-1" },
          { name: "Storefront", id: "proj_2" },
        ],
        count: 2,
        link: { status: "linked" },
      },
      nextActions: [],
    });
    expect(result.exitCode).toBe(0);
  });

  it("requires credentials", async () => {
    const result = await makeCli(fakeClient(), false).run([
      "project",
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

describe("a session the API rejects while the project is resolved", () => {
  /** What the API client throws for a session it can neither use nor
   *  refresh, such as a revoked one. */
  const rejectingClient = () =>
    fakeClient({
      get: (apiPath) => {
        if (apiPath === "/v1/projects") {
          throw credentialsRequiredError("expired");
        }
        return { data: { data: API_PROJECTS } };
      },
    });

  it.each([
    { name: "project show", args: ["project", "show"] },
    {
      name: "project env list --project",
      args: ["project", "env", "list", "--project", "Billing"],
    },
  ])("$name reports the sign-in error, not an internal error", async ({
    args,
  }) => {
    const result = await makeCli(rejectingClient()).run([...args, "--json"], {
      cwd: await tempCwd({ workspaceId: "ws_1", projectId: "proj_1" }),
    });

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "CLI.CREDENTIALS_REQUIRED",
        nextActions: [...credentialsRequiredError("expired").nextActions],
      },
    });
    expect(result.exitCode).toBe(2);
  });
});

describe("prisma project show", () => {
  it("shows the bound project for a pinned directory", async () => {
    const cwd = await tempCwd({ workspaceId: "ws_1", projectId: "proj_1" });
    const result = await makeCli(fakeClient()).run(["project", "show"], {
      cwd,
      env: { HOME: "/nowhere" },
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(result.presented?.data).toMatchObject({
      workspace: { id: "ws_1" },
      project: { id: "proj_1", name: "Billing" },
      resolution: { projectSource: "local-pin" },
    });
    expect(
      blocks(result.presented).find((block) => block.kind === "fields"),
    ).toMatchObject({
      rows: [
        { label: "local repo", value: cwd },
        { label: "platform", value: "Acme Inc / Billing" },
        { label: "region", value: "us-east-1" },
      ],
    });
    // The card shortens $HOME to ~ and glues the workspace and project
    // into one "platform" line. stdout carries the raw path and one
    // fact per line, under the labels this command already uses when
    // the directory is not linked.
    expect(result.presented?.presentation.stdout).toEqual([
      `local repo\t${cwd.replaceAll("\\", "\\\\")}`,
      "workspace\tAcme Inc",
      "project\tBilling",
      "region\tus-east-1",
    ]);
  });

  it("prints one result shape in --json, with the setup suggestion only when unlinked", async () => {
    const unlinked = await makeCli(fakeClient()).run(
      ["project", "show", "--json"],
      { cwd: await tempCwd() },
    );
    // `project show` still writes `null` for an unlinked project.
    const unboundResult = printedResult(unlinked.stdout, {
      allowNull: ["result.project"],
    });
    expect(unboundResult).toMatchObject({
      workspace: { id: "ws_1", name: "Acme Inc" },
      project: null,
      resolution: { projectSource: "unbound" },
      setup: {
        suggestedProjectName: expect.any(String),
        suggestedProjectNameSource: "directory-name",
        candidates: [],
      },
    });
    expect(unboundResult).not.toHaveProperty("recoveryCommands");
    expect(unboundResult).not.toHaveProperty("localBinding");

    const linked = await makeCli(fakeClient()).run(
      ["project", "show", "--json"],
      { cwd: await tempCwd({ workspaceId: "ws_1", projectId: "proj_1" }) },
    );
    const boundResult = printedResult(linked.stdout);
    expect(boundResult).toMatchObject({
      project: { id: "proj_1", name: "Billing" },
      resolution: { projectSource: "local-pin" },
    });
    expect(boundResult).not.toHaveProperty("setup");
  });

  it("treats an unlinked directory as a success with setup next actions", async () => {
    const cwd = await tempCwd();
    const result = await makeCli(fakeClient()).run(["project", "show"], {
      cwd,
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(result.presented?.data).toMatchObject({
      project: null,
      localBinding: { status: "not-linked" },
      resolution: { projectSource: "unbound" },
    });
    expect(blocks(result.presented)[0]).toEqual({
      kind: "summary",
      status: "warn",
      text: "This directory is not linked to a Prisma Project.",
    });
    expect(result.presented?.presentation.next?.at(-1)).toEqual({
      kind: "run-command",
      label: "Retry with an explicit Project",
      command: "prisma project show <id-or-name>",
    });
    // "Not linked" is prose for a reader; stdout leaves the absent field out.
    expect(result.presented?.presentation.stdout).toEqual([
      `local repo\t${cwd.replaceAll("\\", "\\\\")}`,
      "workspace\tAcme Inc",
    ]);
  });

  it("maps an unknown --project to PROJECT.NOT_FOUND", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "show", "nope", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.NOT_FOUND",
        summary: "Project not found",
        why: 'The project "nope" does not exist in workspace "Acme Inc" or is not accessible.',
      },
    });
  });

  it("maps duplicate project names to PROJECT.AMBIGUOUS with the matches", async () => {
    const duplicates = [
      { ...API_PROJECTS[0], id: "proj_a", name: "Billing" },
      { ...API_PROJECTS[0], id: "proj_b", name: "Billing" },
    ];
    const result = await makeCli(fakeClient({ projects: duplicates })).run(
      ["project", "show", "Billing", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.AMBIGUOUS",
        summary: "Project resolution is ambiguous",
        meta: {
          matches: [
            { id: "proj_a", name: "Billing" },
            { id: "proj_b", name: "Billing" },
          ],
        },
      },
    });
  });

  it("maps a pin pointing at a deleted project to PROJECT.LOCAL_STATE_STALE", async () => {
    const cwd = await tempCwd({ workspaceId: "ws_1", projectId: "proj_gone" });
    const result = await makeCli(fakeClient()).run(
      ["project", "show", "--json"],
      { cwd },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.LOCAL_STATE_STALE",
        summary: "Local project binding is stale",
        meta: { pinPath: ".prisma/local.json" },
      },
    });
  });

  it("maps a pin from another workspace to PROJECT.LOCAL_WORKSPACE_MISMATCH", async () => {
    const cwd = await tempCwd({ workspaceId: "ws_other", projectId: "proj_1" });
    const result = await makeCli(fakeClient()).run(
      ["project", "show", "--json"],
      { cwd },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.LOCAL_WORKSPACE_MISMATCH",
        summary: "Project link uses another workspace",
        meta: {
          pinnedWorkspaceId: "ws_other",
          pinnedProjectId: "proj_1",
          activeWorkspaceId: "ws_1",
        },
      },
    });
  });

  it("returns the show result unchanged in json mode", async () => {
    const cwd = await tempCwd({ workspaceId: "ws_1", projectId: "proj_2" });
    const result = await makeCli(fakeClient()).run(
      ["project", "show", "--json"],
      { cwd },
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "project.show",
      result: {
        workspace: { id: WORKSPACE_ID, name: "Acme Inc" },
        project: { id: "proj_2", name: "Storefront" },
        resolution: { projectSource: "local-pin", targetName: "Storefront" },
      },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(fakeClient(), false).run([
      "project",
      "show",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("prisma project create", () => {
  it("creates the project, writes the pin and ignores it in git", async () => {
    const cwd = await tempCwd();
    const created = {
      id: "proj_new",
      name: "my-app",
      defaultRegion: "us-east-1",
    };
    const seen: unknown[] = [];
    const result = await makeCli(
      fakeClient({
        post: (_path, options) => {
          seen.push(options);
          return { data: { data: created } };
        },
      }),
    ).run(["project", "create", "my-app"], { cwd, isTty: { stdout: true } });

    expect(result.exitCode).toBe(0);
    expect(seen).toMatchObject([
      { body: { name: "my-app", region: "us-east-1" } },
    ]);
    expect(result.presented?.data).toMatchObject({
      project: { id: "proj_new", name: "my-app" },
      localPin: { path: ".prisma/local.json" },
      action: "created",
    });
    expect(blocks(result.presented)).toEqual([
      { kind: "summary", status: "ok", text: 'Created Project "my-app"' },
      {
        kind: "summary",
        status: "info",
        text: "Region: us-east-1, the default. It can't be changed later. For another region, create a Project with prisma project create <name> --region <region>.",
      },
      {
        kind: "summary",
        status: "ok",
        text: `Linked "./${path.basename(cwd)}" to Project "my-app"`,
      },
      { kind: "summary", status: "info", text: "Saved .prisma/local.json" },
    ]);
    expect(result.presented?.presentation.stdout).toEqual(["proj_new"]);
    expect(
      JSON.parse(
        await readFile(path.join(cwd, ".prisma", "local.json"), "utf8"),
      ),
    ).toEqual({ workspaceId: "ws_1", projectId: "proj_new" });
    expect(await readFile(path.join(cwd, ".gitignore"), "utf8")).toContain(
      ".prisma/",
    );
    expect(result.presented?.presentation.next).toEqual([
      {
        kind: "run-command",
        label: "prisma git connect",
        command: "prisma git connect",
      },
    ]);
  });

  it("creates the project in the region of --region and says so", async () => {
    const seen: unknown[] = [];
    const result = await makeCli(
      fakeClient({
        post: (_path, options) => {
          seen.push(options);
          return {
            data: {
              data: {
                id: "proj_new",
                name: "my-app",
                defaultRegion: "eu-west-3",
              },
            },
          };
        },
      }),
    ).run(["project", "create", "my-app", "--region", "eu-west-3"], {
      cwd: await tempCwd(),
      isTty: { stdout: true },
    });

    expect(seen).toMatchObject([
      { body: { name: "my-app", region: "eu-west-3" } },
    ]);
    expect(blocks(result.presented)).toContainEqual({
      kind: "summary",
      status: "info",
      text: "Region: eu-west-3. It can't be changed later.",
    });
  });

  it("rejects a whitespace-only name as PROJECT.NAME_REQUIRED", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "create", "   ", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.NAME_REQUIRED",
        summary: "Project create requires a name",
        why: "The project name must be a non-empty value.",
      },
    });
  });

  it("maps a rejected create to PROJECT.CREATE_FAILED with the permission fix", async () => {
    const result = await makeCli(
      fakeClient({
        post: () => ({
          error: { error: { message: "Forbidden (HTTP 403)" } },
          response: new Response(null, { status: 403 }),
        }),
      }),
    ).run(["project", "create", "my-app", "--json"], { cwd: await tempCwd() });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.CREATE_FAILED",
        summary: 'Could not create Project "my-app"',
        why: 'The platform rejected the Project create in workspace "Acme Inc" (HTTP 403).',
        meta: { status: 403 },
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Grant the token permission to create Projects in this workspace, or link an existing Project.",
          },
          {
            kind: "run-command",
            label: "prisma project list",
            command: "prisma project list",
          },
          {
            kind: "run-command",
            label: "prisma project link <id-or-name>",
            command: "prisma project link <id-or-name>",
          },
        ],
      },
    });
  });

  it("settles a cancelled create as cancelled, not as a failed create", async () => {
    const controller = new AbortController();
    const result = await makeCli(
      fakeClient({
        post: () => {
          controller.abort();
          const aborted = new Error("This operation was aborted");
          aborted.name = "AbortError";
          throw aborted;
        },
      }),
    ).run(["project", "create", "my-app", "--json"], {
      cwd: await tempCwd(),
      abort: controller.signal,
    });

    expect(result.exitCode).toBe(130);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.ABORTED" },
    });
  });

  it("maps an unwritable pin location to PROJECT.LOCAL_STATE_WRITE_FAILED", async () => {
    const cwd = await tempCwd();
    await writeFile(path.join(cwd, ".prisma"), "not a directory", "utf8");
    const result = await makeCli(
      fakeClient({
        post: () => ({ data: { data: { id: "proj_new", name: "my-app" } } }),
      }),
    ).run(["project", "create", "my-app", "--json"], { cwd });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.LOCAL_STATE_WRITE_FAILED",
        summary: "Could not save local Project binding",
        meta: { pinPath: ".prisma/local.json" },
      },
    });
  });

  it("serializes the setup result in json mode", async () => {
    const cwd = await tempCwd();
    const result = await makeCli(
      fakeClient({
        post: () => ({ data: { data: { id: "proj_new", name: "my-app" } } }),
      }),
    ).run(["project", "create", "my-app", "--json"], { cwd });

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "project.create",
      result: {
        workspace: { id: WORKSPACE_ID, name: "Acme Inc" },
        project: { id: "proj_new", name: "my-app" },
        link: { path: ".prisma/local.json", status: "linked", changed: true },
        action: "created",
      },
      nextActions: [
        {
          kind: "run-command",
          label: "prisma git connect",
          command: "prisma git connect",
        },
      ],
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(fakeClient(), false).run([
      "project",
      "create",
      "my-app",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("prisma project link", () => {
  it("links the directory to the project named by the positional", async () => {
    const cwd = await tempCwd();
    const result = await makeCli(fakeClient()).run(
      ["project", "link", "Storefront"],
      { cwd, isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(result.presented?.data).toMatchObject({
      project: { id: "proj_2", name: "Storefront" },
      action: "linked",
    });
    expect(blocks(result.presented)).toHaveLength(2);
    expect(result.presented?.presentation.stdout).toEqual(["proj_2"]);
    expect(
      JSON.parse(
        await readFile(path.join(cwd, ".prisma", "local.json"), "utf8"),
      ),
    ).toEqual({ workspaceId: "ws_1", projectId: "proj_2" });
  });

  it("maps an ambiguous positional to PROJECT.AMBIGUOUS", async () => {
    const duplicates = [
      { ...API_PROJECTS[0], id: "proj_a", name: "Billing" },
      { ...API_PROJECTS[0], id: "proj_b", name: "Billing" },
    ];
    const result = await makeCli(fakeClient({ projects: duplicates })).run(
      ["project", "link", "Billing", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "PROJECT.AMBIGUOUS" },
    });
  });

  it("maps an unknown positional to PROJECT.NOT_FOUND", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "link", "nope", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "PROJECT.NOT_FOUND" },
    });
  });

  it("links the project chosen in the picker", async () => {
    const cwd = await tempCwd();
    const result = await makeCli(fakeClient()).run(["project", "link"], {
      cwd,
      answers: ["proj_2"],
      isTty: { stdin: true, stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(result.presented?.data).toMatchObject({
      project: { id: "proj_2", name: "Storefront" },
      action: "linked",
    });
  });

  it("creates a project from the picker, defaulting the name to the directory", async () => {
    const cwd = await tempCwd();
    const seen: unknown[] = [];
    const result = await makeCli(
      fakeClient({
        post: (_path, init) => {
          seen.push(init);
          return {
            data: { data: { id: "proj_new", name: path.basename(cwd) } },
          };
        },
      }),
    ).run(["project", "link"], {
      cwd,
      answers: ["__create__", ""],
      isTty: { stdin: true, stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(seen).toMatchObject([
      { body: { name: path.basename(cwd), region: "us-east-1" } },
    ]);
    expect(result.presented?.data).toMatchObject({
      project: { id: "proj_new" },
      action: "created",
    });
  });

  it("settles a cancelled create from the picker as cancelled", async () => {
    const controller = new AbortController();
    const cwd = await tempCwd();
    const result = await makeCli(
      fakeClient({
        post: () => {
          controller.abort();
          const aborted = new Error("This operation was aborted");
          aborted.name = "AbortError";
          throw aborted;
        },
      }),
    ).run(["project", "link", "--json"], {
      cwd,
      answers: ["__create__", ""],
      isTty: { stdin: true, stdout: true },
      abort: controller.signal,
    });

    expect(result.exitCode).toBe(130);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.ABORTED" },
    });
  });

  it("reports the picker's Cancel choice as CLI.PROMPT_CANCELLED", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "link", "--json"],
      {
        cwd: await tempCwd(),
        answers: ["__cancel__"],
        isTty: { stdin: true, stdout: true },
      },
    );

    expect(result.exitCode).toBe(3);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.PROMPT_CANCELLED" },
    });
  });

  it("fails structurally when the picker cannot run", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "link", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.PROMPT_REQUIRED" },
    });
  });

  it("serializes the setup result in json mode", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "link", "proj_1", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "project.link",
      result: { project: { id: "proj_1" }, action: "linked" },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(fakeClient(), false).run([
      "project",
      "link",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("prisma project rename", () => {
  it("renames the pinned project", async () => {
    const cwd = await tempCwd({ workspaceId: "ws_1", projectId: "proj_1" });
    const result = await makeCli(
      fakeClient({
        patch: () => ({
          data: { data: { id: "proj_1", name: "Billing v2" } },
          response: { status: 200 } as Response,
        }),
      }),
    ).run(["project", "rename", "Billing v2"], {
      cwd,
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(result.presented?.data).toMatchObject({
      project: { id: "proj_1", name: "Billing v2" },
      previousName: "Billing",
    });
    expect(blocks(result.presented)).toEqual([
      { kind: "summary", status: "ok", text: "Renaming project." },
      {
        kind: "fields",
        rows: [
          { label: "workspace", value: "Acme Inc" },
          { label: "project", value: "Billing" },
          { label: "id", value: "proj_1" },
        ],
      },
      {
        kind: "list",
        items: [
          'The project is now named "Billing v2". Directory bindings pin the project id, so they stay valid.',
        ],
      },
    ]);
  });

  it("maps a rejected name to PROJECT.RENAME_FAILED", async () => {
    const cwd = await tempCwd({ workspaceId: "ws_1", projectId: "proj_1" });
    const result = await makeCli(
      fakeClient({
        patch: () => ({
          error: {
            error: {
              message: "Name already taken",
              hint: "Pick another name.",
            },
          },
          response: { status: 422 } as Response,
        }),
      }),
    ).run(["project", "rename", "Storefront", "--json"], { cwd });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.RENAME_FAILED",
        summary: "Project rename failed",
        why: "Name already taken",
        nextActions: [{ kind: "user-choice", label: "Pick another name." }],
      },
    });
  });

  it("maps an unlinked directory to PROJECT.SETUP_REQUIRED", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "rename", "Billing v2", "--json"],
      { cwd: await tempCwd() },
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

  it("returns the rename result unchanged in json mode", async () => {
    const cwd = await tempCwd({ workspaceId: "ws_1", projectId: "proj_1" });
    const result = await makeCli(
      fakeClient({
        patch: () => ({
          data: { data: { id: "proj_1", name: "Billing v2" } },
          response: { status: 200 } as Response,
        }),
      }),
    ).run(["project", "rename", "Billing v2", "--json"], { cwd });

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "project.rename",
      result: {
        workspace: { id: "ws_1" },
        project: { id: "proj_1", name: "Billing v2" },
        previousName: "Billing",
      },
      nextActions: [],
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(fakeClient(), false).run([
      "project",
      "rename",
      "Billing v2",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("prisma project workspace requirement", () => {
  it("names the workspace of the engine's pinned credential", async () => {
    const workspace = await resolveActiveWorkspace({
      activeCredential: async () => ({
        workspaceId: "ws_1",
        workspaceName: "Acme Inc",
      }),
    } as never);

    expect(workspace).toEqual({ id: "ws_1", name: "Acme Inc" });
  });

  it("falls back to the workspace id when nothing names the workspace", async () => {
    const workspace = await resolveActiveWorkspace({
      activeCredential: async () => ({
        workspaceId: "ws_1",
        workspaceName: undefined,
      }),
    } as never);

    expect(workspace).toEqual({ id: "ws_1", name: "ws_1" });
  });

  // needs.credentials already fails a signed-out run, so a null
  // credential only reaches the helper defensively. Under the rev-6
  // model a credential can also name no workspace at all, which is the
  // same failure: the run is authenticated but has no workspace.
  it.each([
    ["no credential", null],
    [
      "a stored credential naming no workspace",
      { workspaceId: undefined, origin: { source: "stored" } },
    ],
  ])("reports the workspace-required error with %s", async (_name, credential) => {
    let error: CliStructuredError | undefined;
    try {
      await resolveActiveWorkspace({
        activeCredential: async () => credential,
      } as never);
    } catch (thrown) {
      error = thrown as CliStructuredError;
    }

    expect(error?.toEnvelope()).toMatchObject({
      code: "AUTH.SESSION_WORKSPACE_MISSING",
      summary: "Workspace required",
      why: "This command needs an active workspace, but the authenticated session does not have one.",
      nextActions: [
        {
          kind: "user-choice",
          label: "Run prisma auth login and choose a workspace.",
        },
        {
          kind: "run-command",
          label: "prisma auth login",
          command: "prisma auth login",
        },
      ],
    });
  });

  const environmentCredential = {
    workspaceId: undefined,
    origin: { source: "environment" },
  };

  it("asks the API about a PRISMA_SERVICE_TOKEN that names no workspace, and reports the API's rejection", async () => {
    const rejected = new CliStructuredError(
      "AUTH.SERVICE_TOKEN_REJECTED",
      "The management API rejected the service token from PRISMA_SERVICE_TOKEN.",
    );
    const paths: string[] = [];
    const api = {
      GET: async (path: string) => {
        paths.push(path);
        throw rejected;
      },
    };

    await expect(
      resolveActiveWorkspace({
        activeCredential: async () => environmentCredential,
        api,
        signal: new AbortController().signal,
      } as never),
    ).rejects.toBe(rejected);
    expect(paths).toEqual(["/v1/me"]);
  });

  it("tells the user to replace or unset a PRISMA_SERVICE_TOKEN the API accepts but that names no workspace", async () => {
    let error: CliStructuredError | undefined;
    try {
      await resolveActiveWorkspace({
        activeCredential: async () => environmentCredential,
        api: { GET: async () => ({ data: { data: {} } }) },
        signal: new AbortController().signal,
      } as never);
    } catch (thrown) {
      error = thrown as CliStructuredError;
    }

    expect(error?.toEnvelope()).toMatchObject({
      code: "AUTH.SERVICE_TOKEN_WORKSPACE_MISSING",
      why: "PRISMA_SERVICE_TOKEN holds a token that names no workspace, and it overrides your stored sessions.",
      nextActions: [
        {
          kind: "user-choice",
          label:
            "Set PRISMA_SERVICE_TOKEN to a service token for your workspace, or unset it to use your stored sessions.",
        },
      ],
    });
    expect(JSON.stringify(error?.toEnvelope())).not.toContain("auth login");
  });
});

interface EnvRow {
  id: string;
  key: string;
  branchId: string | null;
  class: "production" | "preview";
  isManagedBySystem: boolean;
  updatedAt: string;
}

interface BranchRow {
  id: string;
  gitName: string;
  role: "production" | "preview";
  isDefault: boolean;
  variableGroup?: { id: string; name: string; class: string };
}

function envRow(overrides: Partial<EnvRow> = {}): EnvRow {
  return {
    id: "env_1",
    key: "STRIPE_KEY",
    branchId: null,
    class: "production",
    isManagedBySystem: false,
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

interface EnvClientSpec {
  variables?: EnvRow[];
  branches?: BranchRow[];
  writes?: unknown[];
  failWriteFor?: string;
  failWriteStatus?: number;
  createdBranch?: BranchRow;
  failListStatus?: number;
}

function envClient(spec: EnvClientSpec = {}): ManagementApiClient {
  const variables = spec.variables ?? [];
  const branches = spec.branches ?? [];
  const page = { hasMore: false, nextCursor: null };

  return {
    GET: async (
      apiPath: string,
      init?: { params?: { query?: Record<string, string> } },
    ) => {
      if (apiPath === "/v1/projects") {
        return { data: { data: API_PROJECTS } };
      }
      if (apiPath === "/v1/projects/{projectId}/branches") {
        const gitName = init?.params?.query?.gitName;
        return {
          data: {
            data: gitName
              ? branches.filter((branch) => branch.gitName === gitName)
              : branches,
            pagination: page,
          },
        };
      }
      if (spec.failListStatus !== undefined) {
        return {
          error: { error: { message: "boom" } },
          response: new Response(null, { status: spec.failListStatus }),
        };
      }
      const query = init?.params?.query ?? {};
      const matched = variables.filter(
        (row) =>
          row.class === query.class &&
          (query.key === undefined || row.key === query.key) &&
          (query.branchId === undefined || row.branchId === query.branchId),
      );
      return { data: { data: matched, pagination: page } };
    },
    POST: async (apiPath: string, init: { body?: Record<string, unknown> }) => {
      if (apiPath === "/v1/projects/{projectId}/branches") {
        return { data: { data: spec.createdBranch } };
      }
      spec.writes?.push(init.body);
      const key = init.body?.key as string;
      if (spec.failWriteFor === key) {
        return {
          error: { error: { message: "boom" } },
          response: new Response(null, { status: spec.failWriteStatus ?? 500 }),
        };
      }
      return {
        data: {
          data: envRow({
            id: `env_${key}`,
            key,
            class:
              (init.body?.class as "production" | "preview") ?? "production",
            branchId: (init.body?.branchId as string) ?? null,
          }),
        },
      };
    },
    PATCH: async (
      _apiPath: string,
      init: {
        params?: { path?: { envVarId?: string } };
        body?: Record<string, unknown>;
      },
    ) => {
      const existing = variables.find(
        (row) => row.id === init.params?.path?.envVarId,
      );
      if (existing !== undefined && spec.failWriteFor === existing.key) {
        return {
          error: { error: { message: "boom" } },
          response: new Response(null, { status: spec.failWriteStatus ?? 500 }),
        };
      }
      spec.writes?.push({
        envVarId: init.params?.path?.envVarId,
        ...init.body,
      });
      return { data: { data: existing ?? envRow() } };
    },
    DELETE: async (
      _apiPath: string,
      init: { params?: { path?: { envVarId?: string } } },
    ) => {
      spec.writes?.push({ deleted: init.params?.path?.envVarId });
      return { data: { data: {} } };
    },
  } as unknown as ManagementApiClient;
}

async function pinnedCwd() {
  return await tempCwd({ workspaceId: "ws_1", projectId: "proj_1" });
}

describe("prisma project env add", () => {
  it("creates a variable in the role scope", async () => {
    const writes: unknown[] = [];
    const result = await makeCli(envClient({ writes })).run(
      ["project", "env", "add", "STRIPE_KEY=sk_test", "--role", "production"],
      { cwd: await pinnedCwd(), isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(writes).toEqual([
      {
        projectId: "proj_1",
        class: "production",
        key: "STRIPE_KEY",
        value: "sk_test",
      },
    ]);
    expect(result.presented?.data).toMatchObject({
      project: { id: "proj_1", name: "Billing" },
      scope: { kind: "role", role: "production" },
      variable: { key: "STRIPE_KEY", source: "production" },
    });
    expect(blocks(result.presented)[0]).toEqual({
      kind: "summary",
      status: "info",
      text: "Setting a new environment variable.",
    });
    const created = result.presented?.data as { variable: { id: string } };
    expect(result.presented?.presentation.stdout).toEqual([
      created.variable.id,
    ]);
  });

  it("creates the branch on demand and warns that preview has no default", async () => {
    const writes: unknown[] = [];
    const result = await makeCli(
      envClient({
        writes,
        branches: [
          {
            id: "br_main",
            gitName: "main",
            role: "production",
            isDefault: true,
          },
        ],
        createdBranch: {
          id: "br_feature",
          gitName: "feature/foo",
          role: "preview",
          isDefault: false,
        },
      }),
    ).run(
      [
        "project",
        "env",
        "add",
        "DATABASE_URL=postgres://x",
        "--branch",
        "feature/foo",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(writes).toEqual([
      {
        projectId: "proj_1",
        class: "preview",
        branchId: "br_feature",
        key: "DATABASE_URL",
        value: "postgres://x",
      },
    ]);
    expect(result.presented?.diagnostics).toEqual([
      {
        code: "PROJECT.ENV_PREVIEW_DEFAULT_MISSING",
        severity: "warn",
        summary:
          'Variable "DATABASE_URL" does not exist in preview. It will only exist on branch:feature/foo.',
        nextActions: [],
      },
      expect.objectContaining({
        code: "PROJECT.ENV_OVERRIDE_SOON_DEPRECATED",
      }),
    ]);
  });

  it("refuses to create the first branch from project env", async () => {
    const result = await makeCli(envClient({ branches: [] })).run(
      [
        "project",
        "env",
        "add",
        "KEY=value",
        "--branch",
        "feature/foo",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_BRANCH_CREATE_REQUIRES_DEFAULT_BRANCH",
        summary: 'Cannot create branch "feature/foo" from project env',
      },
    });
  });

  it("rejects both scope flags", async () => {
    const result = await makeCli(envClient()).run(
      [
        "project",
        "env",
        "add",
        "KEY=value",
        "--role",
        "preview",
        "--branch",
        "feature/foo",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_CONFLICTING_FLAGS",
        summary: "prisma project env add accepts either --role or --branch",
      },
    });
  });

  it("requires an explicit scope", async () => {
    const result = await makeCli(envClient()).run(
      ["project", "env", "add", "KEY=value", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_SCOPE_REQUIRED",
        summary: "prisma project env add requires --role or --branch",
      },
    });
  });

  it("rejects both input sources", async () => {
    const result = await makeCli(envClient()).run(
      [
        "project",
        "env",
        "add",
        "KEY=value",
        "--file",
        ".env",
        "--role",
        "preview",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_CONFLICTING_FLAGS",
        summary: "prisma project env add accepts either KEY=VALUE or --file",
      },
    });
  });

  it("rejects an assignment without a separator", async () => {
    const result = await makeCli(envClient()).run(
      [
        "project",
        "env",
        "add",
        "not-an-assignment",
        "--role",
        "preview",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_ASSIGNMENT_INVALID",
        summary: "KEY=VALUE argument is missing the = separator",
      },
    });
  });

  it("reads a bare KEY from the environment", async () => {
    const writes: unknown[] = [];
    const result = await makeCli(envClient({ writes })).run(
      ["project", "env", "add", "API_URL", "--role", "preview"],
      { cwd: await pinnedCwd(), env: { API_URL: "https://api.example" } },
    );

    expect(result.exitCode).toBe(0);
    expect(writes).toEqual([
      {
        projectId: "proj_1",
        class: "preview",
        key: "API_URL",
        value: "https://api.example",
      },
    ]);
  });

  it("rejects a key that already exists in the scope", async () => {
    const result = await makeCli(envClient({ variables: [envRow()] })).run(
      [
        "project",
        "env",
        "add",
        "STRIPE_KEY=sk_test",
        "--role",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_VARIABLE_ALREADY_EXISTS",
        summary: 'Variable "STRIPE_KEY" already exists in production',
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Use `prisma project env update` to change an existing variable's value.",
          },
          {
            kind: "run-command",
            command:
              "prisma project env update STRIPE_KEY=<new-value> --role production",
          },
        ],
      },
    });
  });

  it("imports every assignment in a dotenv file", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\nB=2\n", "utf8");
    const writes: unknown[] = [];
    const result = await makeCli(envClient({ writes })).run(
      ["project", "env", "add", "--file", ".env", "--role", "preview"],
      { cwd, isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(writes).toHaveLength(2);
    expect(result.presented?.data).toMatchObject({
      file: { path: ".env", count: 2 },
      variables: [{ key: "A" }, { key: "B" }],
    });
    expect(
      blocks(result.presented).find((block) => block.kind === "table"),
    ).toMatchObject({ columns: ["variable", "id", "status"] });
    const written = result.presented?.data as {
      variables: { key: string; id: string }[];
    };
    expect(result.presented?.presentation.stdout).toEqual(
      written.variables.map((variable) => `${variable.key}\t${variable.id}\t`),
    );
  });

  it("reports the keys written before a file import failed", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\nB=2\n", "utf8");
    const result = await makeCli(envClient({ failWriteFor: "B" })).run(
      [
        "project",
        "env",
        "add",
        "--file",
        ".env",
        "--role",
        "preview",
        "--json",
      ],
      { cwd },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_FILE_APPLY_FAILED",
        summary: 'Failed to add "B" from ".env"',
        meta: { file: ".env", failedKey: "B", writtenKeys: ["A"] },
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Inspect the target scope, then retry the remaining keys once the API issue is resolved.",
          },
          {
            kind: "run-command",
            label: "prisma project env list --role preview",
            command: "prisma project env list --role preview",
          },
          {
            kind: "run-command",
            label:
              "prisma project env add --file <remaining.env> --role preview",
            command:
              "prisma project env add --file <remaining.env> --role preview",
          },
        ],
      },
    });
  });

  it("repeats --project in the steps after a failed file import", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\nB=2\n", "utf8");
    const result = await makeCli(envClient({ failWriteFor: "B" })).run(
      [
        "project",
        "env",
        "add",
        "--file",
        ".env",
        "--role",
        "preview",
        "--project",
        "proj_1",
        "--json",
      ],
      { cwd },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_FILE_APPLY_FAILED",
        nextActions: [
          { kind: "user-choice" },
          {
            kind: "run-command",
            command: "prisma project env list --role preview --project proj_1",
          },
          {
            kind: "run-command",
            command:
              "prisma project env add --file <remaining.env> --role preview --project proj_1",
          },
        ],
      },
    });
  });

  it("turns the split-file comment lines into the reason of the step they explain", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "STRIPE_KEY=1\n", "utf8");
    const result = await makeCli(envClient({ variables: [envRow()] })).run(
      [
        "project",
        "env",
        "add",
        "--file",
        ".env",
        "--role",
        "production",
        "--json",
      ],
      { cwd },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_VARIABLE_ALREADY_EXISTS",
        summary: "1 environment variable(s) already exist in production",
        meta: { keys: ["STRIPE_KEY"] },
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Split the input file by key state: update existing keys and add new keys separately.",
          },
          {
            kind: "run-command",
            label:
              "prisma project env update --file .env.existing --role production",
            command:
              "prisma project env update --file .env.existing --role production",
            reason: 'existing keys: "STRIPE_KEY"',
          },
          {
            kind: "run-command",
            label: "prisma project env add --file .env.new --role production",
            command: "prisma project env add --file .env.new --role production",
            reason: "new keys only",
          },
        ],
      },
    });
  });

  it("reports a forbidden API write as PROJECT.ENV_API_ERROR pointing at sign-in", async () => {
    const result = await makeCli(
      envClient({ failWriteFor: "STRIPE_KEY", failWriteStatus: 403 }),
    ).run(
      [
        "project",
        "env",
        "add",
        "STRIPE_KEY=sk_test",
        "--role",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_API_ERROR",
        summary: "Failed to add STRIPE_KEY",
        why: "The Management API rejected the request as unauthorized or forbidden.",
        meta: { status: 403 },
        nextActions: [
          {
            kind: "run-command",
            label: "prisma auth login",
            command: "prisma auth login",
          },
        ],
      },
    });
  });

  it("returns the stripped result in json mode", async () => {
    const result = await makeCli(envClient()).run(
      [
        "project",
        "env",
        "add",
        "STRIPE_KEY=sk_test",
        "--role",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "project.env.add",
      result: {
        project: { id: "proj_1", name: "Billing" },
        scope: { kind: "role", role: "production" },
        variables: [{ key: "STRIPE_KEY", isManagedBySystem: false }],
      },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(envClient(), false).run([
      "project",
      "env",
      "add",
      "STRIPE_KEY=sk_test",
      "--role",
      "production",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("prisma project env update", () => {
  it("replaces the value of an existing variable", async () => {
    const writes: unknown[] = [];
    const result = await makeCli(
      envClient({ writes, variables: [envRow()] }),
    ).run(
      ["project", "env", "update", "STRIPE_KEY=sk_new", "--role", "production"],
      { cwd: await pinnedCwd(), isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(writes).toEqual([{ envVarId: "env_1", value: "sk_new" }]);
    expect(blocks(result.presented)[0]).toEqual({
      kind: "summary",
      status: "info",
      text: "Replacing the environment variable's value.",
    });
  });

  it("reports a missing variable", async () => {
    const result = await makeCli(envClient()).run(
      [
        "project",
        "env",
        "update",
        "STRIPE_KEY=sk_new",
        "--role",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_VARIABLE_NOT_FOUND",
        summary: 'Variable "STRIPE_KEY" not found in production',
      },
    });
  });

  it("does not create a missing branch", async () => {
    const result = await makeCli(envClient({ branches: [] })).run(
      [
        "project",
        "env",
        "update",
        "KEY=value",
        "--branch",
        "feature/foo",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_BRANCH_NOT_FOUND",
        summary: 'Branch "feature/foo" not found',
      },
    });
  });

  it("reports the file keys that do not exist yet", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\nB=2\n", "utf8");
    const result = await makeCli(envClient()).run(
      [
        "project",
        "env",
        "update",
        "--file",
        ".env",
        "--role",
        "preview",
        "--json",
      ],
      { cwd },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_VARIABLE_NOT_FOUND",
        summary: "2 environment variable(s) not found in preview",
        meta: { keys: ["A", "B"] },
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Split the input file by key state: add missing keys and update existing keys separately.",
          },
          {
            kind: "run-command",
            label: "prisma project env add --file .env.new --role preview",
            command: "prisma project env add --file .env.new --role preview",
            reason: 'missing keys: "A", "B"',
          },
          {
            kind: "run-command",
            label:
              "prisma project env update --file .env.existing --role preview",
            command:
              "prisma project env update --file .env.existing --role preview",
            reason: "existing keys only",
          },
        ],
      },
    });
  });

  it("returns the stripped result in json mode", async () => {
    const result = await makeCli(envClient({ variables: [envRow()] })).run(
      [
        "project",
        "env",
        "update",
        "STRIPE_KEY=sk_new",
        "--role",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "project.env.update",
      result: {
        project: { id: "proj_1", name: "Billing" },
        variables: [{ key: "STRIPE_KEY" }],
      },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(envClient(), false).run([
      "project",
      "env",
      "update",
      "STRIPE_KEY=sk_new",
      "--role",
      "production",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });

  it("replaces a value in a branch scope", async () => {
    const writes: unknown[] = [];
    const result = await makeCli(
      envClient({
        writes,
        variables: [
          envRow({ id: "env_br", class: "preview", branchId: "br_feature" }),
        ],
        branches: [
          {
            id: "br_feature",
            gitName: "feature/foo",
            role: "preview",
            isDefault: false,
          },
        ],
      }),
    ).run(
      [
        "project",
        "env",
        "update",
        "STRIPE_KEY=sk_new",
        "--branch",
        "feature/foo",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(writes).toEqual([{ envVarId: "env_br", value: "sk_new" }]);
    // A branch is the same object here as in every command.
    const printed = printedResult(result.stdout);
    const branchScope = {
      kind: "branch",
      branch: { id: "br_feature", name: "feature/foo", role: "preview" },
    };
    expect(printed.scope).toEqual(branchScope);
    expect(printed.variables).toMatchObject([{ scope: branchScope }]);
    expect(result.presented?.data).toMatchObject({
      scope: {
        kind: "branch",
        branchName: "feature/foo",
        branchId: "br_feature",
      },
    });
  });

  it("replaces every assignment in a dotenv file", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\nB=2\n", "utf8");
    const writes: unknown[] = [];
    const result = await makeCli(
      envClient({
        writes,
        variables: [
          envRow({ id: "env_a", key: "A", class: "preview" }),
          envRow({ id: "env_b", key: "B", class: "preview" }),
        ],
      }),
    ).run(["project", "env", "update", "--file", ".env", "--role", "preview"], {
      cwd,
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(writes).toEqual([
      { envVarId: "env_a", value: "1" },
      { envVarId: "env_b", value: "2" },
    ]);
    expect(result.presented?.data).toMatchObject({
      file: { path: ".env", count: 2 },
    });
    expect(blocks(result.presented)[0]).toEqual({
      kind: "summary",
      status: "info",
      text: "Replacing environment variable values from file.",
    });
  });

  it("reports the keys written before a file replace failed", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\nB=2\n", "utf8");
    const result = await makeCli(
      envClient({
        failWriteFor: "B",
        variables: [
          envRow({ id: "env_a", key: "A", class: "preview" }),
          envRow({ id: "env_b", key: "B", class: "preview" }),
        ],
      }),
    ).run(
      [
        "project",
        "env",
        "update",
        "--file",
        ".env",
        "--role",
        "preview",
        "--json",
      ],
      { cwd },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_FILE_APPLY_FAILED",
        summary: 'Failed to update "B" from ".env"',
        meta: { file: ".env", failedKey: "B", writtenKeys: ["A"] },
      },
    });
  });

  it("rejects both scope flags", async () => {
    const result = await makeCli(envClient()).run(
      [
        "project",
        "env",
        "update",
        "KEY=value",
        "--role",
        "preview",
        "--branch",
        "feature/foo",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_CONFLICTING_FLAGS",
        summary: "prisma project env update accepts either --role or --branch",
      },
    });
  });

  it("requires an explicit scope", async () => {
    const result = await makeCli(envClient()).run(
      ["project", "env", "update", "KEY=value", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_SCOPE_REQUIRED",
        summary: "prisma project env update requires --role or --branch",
      },
    });
  });

  it("rejects both input sources", async () => {
    const result = await makeCli(envClient()).run(
      [
        "project",
        "env",
        "update",
        "KEY=value",
        "--file",
        ".env",
        "--role",
        "preview",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_CONFLICTING_FLAGS",
        summary: "prisma project env update accepts either KEY=VALUE or --file",
      },
    });
  });

  it("rejects an assignment without a separator", async () => {
    const result = await makeCli(envClient()).run(
      [
        "project",
        "env",
        "update",
        "not-an-assignment",
        "--role",
        "preview",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_ASSIGNMENT_INVALID",
        summary: "KEY=VALUE argument is missing the = separator",
      },
    });
  });

  it("reads a bare KEY from the environment", async () => {
    const writes: unknown[] = [];
    const result = await makeCli(
      envClient({
        writes,
        variables: [envRow({ id: "env_api", key: "API_URL" })],
      }),
    ).run(["project", "env", "update", "API_URL", "--role", "production"], {
      cwd: await pinnedCwd(),
      env: { API_URL: "https://api.example" },
    });

    expect(result.exitCode).toBe(0);
    expect(writes).toEqual([
      { envVarId: "env_api", value: "https://api.example" },
    ]);
  });
});

describe("prisma project env list", () => {
  it("lists the variables of an explicit role scope", async () => {
    const result = await makeCli(
      envClient({
        variables: [
          envRow(),
          envRow({ id: "env_2", key: "API_URL", isManagedBySystem: true }),
        ],
      }),
    ).run(["project", "env", "list", "--role", "production"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(
      blocks(result.presented).find((block) => block.kind === "table"),
    ).toEqual({
      kind: "table",
      columns: ["variable", "id", "status"],
      rows: [
        ["STRIPE_KEY (production)", "env_1", ""],
        ["API_URL (production)", "env_2", "default"],
      ],
    });
    // The human table decorates the key with its source; the stdout lane
    // carries the bare key so a consumer does not have to split on " ("
    // to recover it (conventions §8).
    expect(result.presented?.presentation.stdout).toEqual([
      "STRIPE_KEY\tenv_1\t",
      "API_URL\tenv_2\tdefault",
    ]);
  });

  it("falls back to the overview scope outside a git repository", async () => {
    const result = await makeCli(
      envClient({
        variables: [
          envRow(),
          envRow({ id: "env_2", key: "API_URL", class: "preview" }),
        ],
      }),
    ).run(["project", "env", "list"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.presented?.data).toMatchObject({
      scope: { kind: "overview" },
      target: { source: "overview", envMap: "overview" },
    });
    expect(
      blocks(result.presented).find((block) => block.kind === "fields"),
    ).toEqual({
      kind: "fields",
      rows: [{ label: "target", value: "overview" }],
    });
  });

  it("ignores the local git branch and lists the overview when no scope is passed", async () => {
    const cwd = await pinnedCwd();
    await mkdir(path.join(cwd, ".git"), { recursive: true });
    await writeFile(
      path.join(cwd, ".git", "HEAD"),
      "ref: refs/heads/feature/foo\n",
      "utf8",
    );
    const result = await makeCli(envClient({ branches: [] })).run(
      ["project", "env", "list"],
      { cwd, isTty: { stdout: true } },
    );

    // Nothing is inferred from ambient context: the checkout branch
    // never selects a scope.
    expect(result.presented?.data).toMatchObject({
      scope: { kind: "overview" },
      target: { source: "overview", envMap: "overview" },
    });
  });

  it("suggests adding a variable when the scope is empty", async () => {
    const result = await makeCli(envClient()).run(
      ["project", "env", "list", "--role", "preview"],
      { cwd: await pinnedCwd(), isTty: { stdout: true } },
    );

    expect(blocks(result.presented)).toContainEqual({
      kind: "summary",
      status: "info",
      text: "No environment variables defined in this scope.",
    });
    expect(result.presented?.presentation.next).toEqual([
      {
        kind: "run-command",
        label: "prisma project env add KEY=value --role preview",
        command: "prisma project env add KEY=value --role preview",
      },
    ]);
  });

  it("maps a failed variables listing to PROJECT.ENV_API_ERROR", async () => {
    const result = await makeCli(envClient({ failListStatus: 500 })).run(
      ["project", "env", "list", "--role", "production", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_API_ERROR",
        summary: "Failed to list environment variables",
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

  it("serializes the legacy list envelope in json mode", async () => {
    const result = await makeCli(envClient({ variables: [envRow()] })).run(
      ["project", "env", "list", "--role", "production", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "project.env.list",
      result: {
        context: {
          project: { id: "proj_1", name: "Billing" },
          scope: { kind: "role", role: "production" },
        },
        items: [
          {
            key: "STRIPE_KEY",
            id: "env_1",
            source: "production",
            isManagedBySystem: false,
          },
        ],
        count: 1,
      },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(envClient(), false).run([
      "project",
      "env",
      "list",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });

  it("--branch: the branch-override row wins over the preview row", async () => {
    const client = envClient({
      branches: [
        {
          id: "br_feature",
          gitName: "feature/foo",
          role: "preview",
          isDefault: false,
        },
      ],
      variables: [
        envRow({
          id: "env_prev",
          key: "STRIPE_KEY",
          class: "preview",
          branchId: null,
        }),
        envRow({
          id: "env_ovr",
          key: "STRIPE_KEY",
          class: "preview",
          branchId: "br_feature",
        }),
      ],
    });

    const stdoutResult = await makeCli(client).run(
      ["project", "env", "list", "--branch", "feature/foo"],
      { cwd: await pinnedCwd(), isTty: { stdout: true } },
    );
    expect(stdoutResult.exitCode).toBe(0);
    expect(stdoutResult.presented?.presentation.stdout).toEqual([
      "STRIPE_KEY\tenv_ovr\t",
    ]);

    const jsonResult = await makeCli(client).run(
      ["project", "env", "list", "--branch", "feature/foo", "--json"],
      { cwd: await pinnedCwd() },
    );
    expect(jsonResult.exitCode).toBe(0);
    expect(jsonResult.envelope).toMatchObject({
      ok: true,
      result: {
        context: {
          scope: {
            kind: "branch",
            branch: { id: "br_feature", name: "feature/foo" },
          },
        },
        items: [
          { id: "env_ovr", key: "STRIPE_KEY", source: "branch:feature/foo" },
        ],
      },
    });
  });

  it("shows an override with source branch:<name>", async () => {
    const result = await makeCli(
      envClient({
        branches: [
          {
            id: "br_staging",
            gitName: "staging",
            role: "preview",
            isDefault: false,
          },
        ],
        variables: [
          envRow({
            id: "env_ovr",
            key: "API_URL",
            class: "preview",
            branchId: "br_staging",
          }),
        ],
      }),
    ).run(["project", "env", "list", "--branch", "staging", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    const envelope = result.envelope;
    expect(envelope).toMatchObject({
      ok: true,
      result: {
        items: [
          {
            id: "env_ovr",
            key: "API_URL",
            source: "branch:staging",
            scope: {
              kind: "branch",
              branch: { id: "br_staging", name: "staging" },
            },
          },
        ],
      },
    });
  });

  it("finds an override's id on the second page", async () => {
    const client = envClient({
      branches: [
        {
          id: "br_staging",
          gitName: "staging",
          role: "preview",
          isDefault: false,
        },
      ],
    });
    const firstGet = client.GET;
    client.GET = (async (
      path: string,
      init: { params: { query: Record<string, string> } },
    ) => {
      if (path !== "/v1/environment-variables") {
        return firstGet(path as never, init as never);
      }
      return init.params.query.cursor === "page2"
        ? {
            data: {
              data: [
                envRow({
                  id: "env_ovr",
                  key: "API_URL",
                  class: "preview",
                  branchId: "br_staging",
                }),
              ],
              pagination: { hasMore: false, nextCursor: null },
            },
          }
        : {
            data: {
              data: [],
              pagination: { hasMore: true, nextCursor: "page2" },
            },
          };
    }) as never;

    const result = await makeCli(client).run(
      ["project", "env", "list", "--branch", "staging", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      result: { items: [{ id: "env_ovr", source: "branch:staging" }] },
    });
  });

  it("--branch shows the preview row when the branch has no override", async () => {
    const result = await makeCli(
      envClient({
        branches: [
          {
            id: "br_feature",
            gitName: "feature/foo",
            role: "preview",
            isDefault: false,
          },
        ],
        variables: [
          envRow({
            id: "env_prev",
            key: "STRIPE_KEY",
            class: "preview",
            branchId: null,
          }),
        ],
      }),
    ).run(["project", "env", "list", "--branch", "feature/foo", "--json"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    const envelope = result.envelope;
    expect(envelope).toMatchObject({
      ok: true,
      result: {
        context: {
          scope: {
            kind: "branch",
            branch: { id: "br_feature", name: "feature/foo" },
          },
        },
        items: [{ id: "env_prev", key: "STRIPE_KEY", source: "preview" }],
      },
    });
  });
});

describe("prisma project env delete", () => {
  it("deletes the variable from the scope", async () => {
    const writes: unknown[] = [];
    const result = await makeCli(
      envClient({ writes, variables: [envRow()] }),
    ).run(
      [
        "project",
        "env",
        "delete",
        "STRIPE_KEY",
        "--role",
        "production",
        "--confirm",
        "STRIPE_KEY",
      ],
      { cwd: await pinnedCwd(), isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(writes).toEqual([{ deleted: "env_1" }]);
    expect(blocks(result.presented)).toEqual([
      {
        kind: "summary",
        status: "info",
        text: "Deleting the environment variable from the scope.",
      },
      {
        kind: "fields",
        rows: [
          { label: "project", value: "Billing" },
          { label: "scope", value: "production" },
          { label: "key", value: "STRIPE_KEY" },
        ],
      },
    ]);
  });

  it("reports a key that is not in the scope", async () => {
    const result = await makeCli(envClient()).run(
      [
        "project",
        "env",
        "delete",
        "STRIPE_KEY",
        "--role",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_VARIABLE_NOT_FOUND",
        summary: 'Variable "STRIPE_KEY" not found in production',
        nextActions: [
          {
            kind: "user-choice",
            label:
              "List the variables in the same scope with the command below.",
          },
          {
            kind: "run-command",
            command: "prisma project env list --role production",
          },
        ],
      },
    });
  });

  it("repeats --project in the list step for a key that is not in the scope", async () => {
    const result = await makeCli(envClient()).run(
      [
        "project",
        "env",
        "delete",
        "STRIPE_KEY",
        "--role",
        "production",
        "--project",
        "proj_1",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_VARIABLE_NOT_FOUND",
        nextActions: [
          { kind: "user-choice" },
          {
            kind: "run-command",
            command:
              "prisma project env list --role production --project proj_1",
          },
        ],
      },
    });
  });

  it("refuses to delete without consent in a non-interactive run", async () => {
    const writes: unknown[] = [];
    const result = await makeCli(
      envClient({ writes, variables: [envRow()] }),
    ).run(
      [
        "project",
        "env",
        "delete",
        "STRIPE_KEY",
        "--role",
        "production",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
    expect(writes).toEqual([]);
  });

  it("refuses a --confirm that names another key", async () => {
    const writes: unknown[] = [];
    const result = await makeCli(
      envClient({ writes, variables: [envRow()] }),
    ).run(
      [
        "project",
        "env",
        "delete",
        "STRIPE_KEY",
        "--role",
        "production",
        "--confirm",
        "STRIPE_KEYS",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(writes).toEqual([]);
  });

  it("returns the stripped result in json mode", async () => {
    const result = await makeCli(envClient({ variables: [envRow()] })).run(
      [
        "project",
        "env",
        "delete",
        "STRIPE_KEY",
        "--role",
        "production",
        "--confirm",
        "STRIPE_KEY",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "project.env.delete",
      result: {
        project: { id: "proj_1", name: "Billing" },
        variable: {
          key: "STRIPE_KEY",
          scope: { kind: "role", role: "production" },
        },
      },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(envClient(), false).run([
      "project",
      "env",
      "delete",
      "STRIPE_KEY",
      "--role",
      "production",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });

  it("deletes a variable from a branch scope", async () => {
    const writes: unknown[] = [];
    const result = await makeCli(
      envClient({
        writes,
        variables: [
          envRow({ id: "env_br", class: "preview", branchId: "br_feature" }),
        ],
        branches: [
          {
            id: "br_feature",
            gitName: "feature/foo",
            role: "preview",
            isDefault: false,
          },
        ],
      }),
    ).run(
      [
        "project",
        "env",
        "delete",
        "STRIPE_KEY",
        "--branch",
        "feature/foo",
        "--confirm",
        "STRIPE_KEY",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(writes).toEqual([{ deleted: "env_br" }]);
  });

  it("rejects both scope flags", async () => {
    const result = await makeCli(envClient()).run(
      [
        "project",
        "env",
        "delete",
        "STRIPE_KEY",
        "--role",
        "preview",
        "--branch",
        "feature/foo",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_CONFLICTING_FLAGS",
        summary: "prisma project env delete accepts either --role or --branch",
      },
    });
  });

  it("requires an explicit scope", async () => {
    const result = await makeCli(envClient()).run(
      ["project", "env", "delete", "STRIPE_KEY", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_SCOPE_REQUIRED",
        summary: "prisma project env delete requires --role or --branch",
      },
    });
  });
});

describe("prisma project env deprecation warnings", () => {
  const featureBranch = {
    id: "br_feature",
    gitName: "feature/foo",
    role: "preview" as const,
    isDefault: false,
  };
  const override = envRow({
    id: "env_br",
    class: "preview",
    branchId: "br_feature",
  });

  it.each([
    {
      command: "add",
      args: ["STRIPE_KEY=sk_test", "--role", "production"],
      variables: [],
      replacement: "prisma project variable add --group production",
    },
    {
      command: "update",
      args: ["STRIPE_KEY=sk_new", "--role", "production"],
      variables: [envRow()],
      replacement: "prisma project variable update --group production",
    },
    {
      command: "delete",
      args: ["STRIPE_KEY", "--role", "production", "--confirm", "STRIPE_KEY"],
      variables: [envRow()],
      replacement: "prisma project variable delete --group production",
    },
    {
      command: "list",
      args: ["--role", "production"],
      variables: [envRow()],
      replacement: "prisma project variable list --group production",
    },
    {
      command: "list",
      args: [],
      variables: [envRow()],
      replacement: "prisma project variable list",
    },
  ])("project env $command $args warns that it will soon be deprecated and names its replacement", async ({
    command,
    args,
    variables,
    replacement,
  }) => {
    const result = await makeCli(envClient({ variables })).run(
      ["project", "env", command, ...args],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(result.presented?.diagnostics).toEqual([
      {
        code: "PROJECT.ENV_SOON_DEPRECATED",
        severity: "warn",
        summary: `\`prisma project env\` will soon be deprecated. Use \`${replacement}\` instead.`,
        nextActions: [
          {
            kind: "run-command",
            label: `prisma project variable ${command} --help`,
            command: `prisma project variable ${command} --help`,
          },
        ],
      },
    ]);
  });

  it.each([
    {
      command: "add",
      args: ["STRIPE_KEY=sk_branch", "--branch", "feature/foo"],
      variables: [envRow({ id: "env_prev", class: "preview" })],
    },
    {
      command: "update",
      args: ["STRIPE_KEY=sk_new", "--branch", "feature/foo"],
      variables: [override],
    },
    {
      command: "delete",
      args: [
        "STRIPE_KEY",
        "--branch",
        "feature/foo",
        "--confirm",
        "STRIPE_KEY",
      ],
      variables: [override],
    },
  ])("project env $command --branch warns that branch overrides will soon be deprecated, and suggests branch and service variables", async ({
    command,
    args,
    variables,
  }) => {
    const result = await makeCli(
      envClient({ branches: [featureBranch], variables }),
    ).run(["project", "env", command, ...args], { cwd: await pinnedCwd() });

    expect(result.exitCode).toBe(0);
    expect(result.presented?.diagnostics).toEqual([
      {
        code: "PROJECT.ENV_OVERRIDE_SOON_DEPRECATED",
        severity: "warn",
        summary:
          "Branch overrides and `prisma project env` will soon be deprecated. Use a variable group or a service variable instead.",
        why: "A variable in a variable group reaches every branch that receives the group. A service variable is stored on one service, and wins over the group's value for that service only.",
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Give this branch its own variable group. First list the keys it receives now: `prisma project variable list --branch feature/foo`. Then create the group: `prisma project variable group create <group-name> --equals feature/foo`. From then on the branch receives only that group's variables, so add every key it needs before its next deploy. Values are never shown, so take each value from where you keep it.",
          },
          {
            kind: "user-choice",
            label:
              "Add a variable to the group: `prisma project variable add KEY=<value> --group <group-name>`.",
          },
          {
            kind: "user-choice",
            label:
              "For a value that only one service reads, set a service variable on the service's Variables page in Console.",
          },
        ],
      },
    ]);
  });

  it("gives project env list --branch the general warning, because project variable list reads a branch too", async () => {
    const result = await makeCli(
      envClient({ branches: [featureBranch], variables: [override] }),
    ).run(["project", "env", "list", "--branch", "feature/foo"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    expect(
      result.presented?.diagnostics.map((diagnostic) => [
        diagnostic.code,
        diagnostic.summary,
      ]),
    ).toEqual([
      [
        "PROJECT.ENV_SOON_DEPRECATED",
        "`prisma project env` will soon be deprecated. Use `prisma project variable list --branch feature/foo` instead.",
      ],
    ]);
  });

  it("repeats --project in the commands it suggests", async () => {
    const roleRun = await makeCli(envClient()).run(
      [
        "project",
        "env",
        "add",
        "STRIPE_KEY=sk_test",
        "--role",
        "production",
        "--project",
        "proj_1",
      ],
      { cwd: await pinnedCwd() },
    );
    expect(roleRun.exitCode).toBe(0);
    expect(roleRun.presented?.diagnostics.at(-1)?.summary).toBe(
      "`prisma project env` will soon be deprecated. Use `prisma project variable add --group production --project proj_1` instead.",
    );

    const branchRun = await makeCli(
      envClient({ branches: [featureBranch], variables: [override] }),
    ).run(
      [
        "project",
        "env",
        "update",
        "STRIPE_KEY=sk_new",
        "--branch",
        "feature/foo",
        "--project",
        "proj_1",
      ],
      { cwd: await pinnedCwd() },
    );
    expect(branchRun.exitCode).toBe(0);
    expect(
      branchRun.presented?.diagnostics
        .at(-1)
        ?.nextActions.map((action) => action.label),
    ).toEqual([
      "Give this branch its own variable group. First list the keys it receives now: `prisma project variable list --branch feature/foo --project proj_1`. Then create the group: `prisma project variable group create <group-name> --equals feature/foo --project proj_1`. From then on the branch receives only that group's variables, so add every key it needs before its next deploy. Values are never shown, so take each value from where you keep it.",
      "Add a variable to the group: `prisma project variable add KEY=<value> --group <group-name> --project proj_1`.",
      "For a value that only one service reads, set a service variable on the service's Variables page in Console.",
    ]);
  });

  it("prints the warning on stderr and keeps stdout to the command's data", async () => {
    const result = await makeCli(envClient()).run(
      ["project", "env", "add", "STRIPE_KEY=sk_test", "--role", "production"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(
      "⚠ [PROJECT.ENV_SOON_DEPRECATED] `prisma project env` will soon be deprecated. Use `prisma project variable add --group production` instead.",
    );
    expect(result.stdout).not.toContain("deprecated");
  });

  it("puts the warning in the JSON envelope", async () => {
    const result = await makeCli(envClient({ variables: [envRow()] })).run(
      ["project", "env", "list", "--role", "production", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(result.envelope).toMatchObject({
      ok: true,
      diagnostics: [{ code: "PROJECT.ENV_SOON_DEPRECATED", severity: "warn" }],
    });
  });
});

describe("prisma project delete", () => {
  it("deletes the project and clears a pin that points at it", async () => {
    const cwd = await tempCwd({ workspaceId: "ws_1", projectId: "proj_1" });
    const result = await makeCli(fakeClient()).run(
      ["project", "delete", "proj_1", "--confirm", "proj_1"],
      { cwd, isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(result.presented?.data).toMatchObject({
      project: { id: "proj_1", name: "Billing" },
      localPin: { cleared: true },
    });
    expect(blocks(result.presented)).toEqual([
      { kind: "summary", status: "ok", text: "Deleting project." },
      {
        kind: "fields",
        rows: [
          { label: "workspace", value: "Acme Inc" },
          { label: "project", value: "Billing" },
          { label: "id", value: "proj_1" },
        ],
      },
      {
        kind: "list",
        items: [
          "The project, its databases, and its apps were deleted.",
          "This directory's local project binding was cleared.",
        ],
      },
    ]);
    expect(existsSync(path.join(cwd, ".prisma", "local.json"))).toBe(false);
  });

  // Provoking a failed delete needs a directory whose permissions stop it,
  // which Windows does not have: chmod there sets a read-only attribute on
  // files and leaves directory entries removable. The behaviour under test
  // is platform-independent, only the way of provoking it is not.
  it.skipIf(process.platform === "win32")(
    "warns when the pin it should clear cannot be deleted",
    async () => {
      const cwd = await tempCwd({ workspaceId: "ws_1", projectId: "proj_1" });
      await chmod(path.join(cwd, ".prisma"), 0o555);
      try {
        const result = await makeCli(fakeClient()).run(
          ["project", "delete", "proj_1", "--confirm", "proj_1"],
          { cwd },
        );

        expect(result.exitCode).toBe(0);
        expect(result.presented?.data).toMatchObject({
          localPin: { cleared: false },
        });
        expect(result.presented?.diagnostics).toEqual([
          {
            code: "PROJECT.LOCAL_STATE_WRITE_FAILED",
            severity: "warn",
            summary:
              "The local pin .prisma/local.json points at the deleted project but could not be deleted.",
            nextActions: [],
          },
        ]);
      } finally {
        await chmod(path.join(cwd, ".prisma"), 0o755);
      }
    },
  );

  it("refuses to delete without consent in a non-interactive run", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "delete", "proj_1", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
  });

  it("refuses to delete when --yes stands in for consent", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "delete", "proj_1", "--yes", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
  });

  it("deletes the project when the typed answer is the project id", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "delete", "proj_1"],
      {
        cwd: await tempCwd(),
        answers: ["proj_1"],
        isTty: { stdin: true, stdout: true },
      },
    );

    expect(result.exitCode).toBe(0);
    expect(result.presented?.data).toMatchObject({ project: { id: "proj_1" } });
  });

  it("fails when the typed answer is not the project id", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "delete", "proj_1", "--json"],
      {
        cwd: await tempCwd(),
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

  it("maps a blocked deletion to PROJECT.DELETE_BLOCKED", async () => {
    const result = await makeCli(
      fakeClient({
        del: () => ({
          error: { error: { message: "Project still has deployments." } },
          response: new Response(null, { status: 400 }),
        }),
      }),
    ).run(["project", "delete", "proj_1", "--confirm", "proj_1", "--json"], {
      cwd: await tempCwd(),
    });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.DELETE_BLOCKED",
        summary: "Project cannot be deleted yet",
        why: "Project still has deployments.",
      },
    });
  });

  it("maps an unknown positional to PROJECT.NOT_FOUND", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "delete", "nope", "--confirm", "nope", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "PROJECT.NOT_FOUND" },
    });
  });

  it("maps an ambiguous positional to PROJECT.AMBIGUOUS", async () => {
    const duplicates = [
      { ...API_PROJECTS[0], id: "proj_a", name: "Billing" },
      { ...API_PROJECTS[0], id: "proj_b", name: "Billing" },
    ];
    const result = await makeCli(fakeClient({ projects: duplicates })).run(
      ["project", "delete", "Billing", "--confirm", "Billing", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "PROJECT.AMBIGUOUS" },
    });
  });

  it("returns the delete result unchanged in json mode", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "delete", "proj_1", "--confirm", "proj_1", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "project.delete",
      result: {
        workspace: { id: WORKSPACE_ID, name: "Acme Inc" },
        project: { id: "proj_1", name: "Billing" },
        link: { changed: false },
      },
      nextActions: [],
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(fakeClient(), false).run([
      "project",
      "delete",
      "proj_1",
      "--confirm",
      "proj_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("prisma project transfer", () => {
  it("transfers to a locally authenticated workspace and rewrites the pin", async () => {
    vi.mocked(resolveRecipientWorkspaceSession).mockResolvedValue({
      workspace: { id: "ws_2", name: "Prisma Labs" },
      accessToken: "recipient-token",
    } as never);
    const cwd = await tempCwd({ workspaceId: "ws_1", projectId: "proj_1" });
    const posts: unknown[] = [];
    const result = await makeCli(
      fakeClient({
        post: (apiPath, init) => {
          posts.push({ apiPath, init });
          return { data: { data: {} } };
        },
      }),
    ).run(
      [
        "project",
        "transfer",
        "proj_1",
        "--to-workspace",
        "Prisma Labs",
        "--confirm",
        "proj_1",
      ],
      { cwd, isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(posts).toMatchObject([
      {
        apiPath: "/v1/projects/{id}/transfer",
        init: { body: { recipientAccessToken: "recipient-token" } },
      },
    ]);
    expect(result.presented?.data).toMatchObject({
      recipient: {
        workspace: { id: "ws_2", name: "Prisma Labs" },
        source: "workspace-session",
      },
      localPin: { action: "rewritten" },
    });
    expect(
      JSON.parse(
        await readFile(path.join(cwd, ".prisma", "local.json"), "utf8"),
      ),
    ).toEqual({ workspaceId: "ws_2", projectId: "proj_1" });
    expect(result.presented?.presentation.next).toEqual([
      {
        kind: "run-command",
        label: "prisma auth workspace use 'Prisma Labs'",
        command: "prisma auth workspace use 'Prisma Labs'",
      },
    ]);
  });

  it("transfers with a recipient token and clears the pin", async () => {
    const cwd = await tempCwd({ workspaceId: "ws_1", projectId: "proj_1" });
    const result = await makeCli(fakeClient()).run(
      [
        "project",
        "transfer",
        "proj_1",
        "--recipient-token",
        "tok_recipient",
        "--confirm",
        "proj_1",
      ],
      { cwd },
    );

    expect(result.exitCode).toBe(0);
    expect(result.presented?.data).toMatchObject({
      recipient: { source: "recipient-token" },
      localPin: { action: "cleared" },
    });
    expect(existsSync(path.join(cwd, ".prisma", "local.json"))).toBe(false);
    expect(result.presented?.presentation.next).toEqual([]);
  });

  it("rejects both recipient sources", async () => {
    const result = await makeCli(fakeClient()).run(
      [
        "project",
        "transfer",
        "proj_1",
        "--to-workspace",
        "Prisma Labs",
        "--recipient-token",
        "tok",
        "--confirm",
        "proj_1",
        "--json",
      ],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.CONFLICTING_FLAGS",
        summary: "Choose one transfer recipient source",
        why: "--to-workspace and --recipient-token are mutually exclusive.",
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Pass either --to-workspace <id-or-name> or --recipient-token <token>.",
          },
          {
            kind: "run-command",
            command:
              "prisma project transfer <project> --to-workspace <id-or-name> --confirm <project-id>",
          },
        ],
      },
    });
  });

  it("requires a recipient source", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "transfer", "proj_1", "--confirm", "proj_1", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.TRANSFER_RECIPIENT_REQUIRED",
        summary: "Transfer recipient required",
        why: "Project transfer needs the receiving workspace.",
      },
    });
  });

  it("refuses --to-workspace under a service token", async () => {
    const result = await makeCli(fakeClient()).run(
      [
        "project",
        "transfer",
        "proj_1",
        "--to-workspace",
        "Prisma Labs",
        "--confirm",
        "proj_1",
        "--json",
      ],
      { cwd: await tempCwd(), env: { PRISMA_SERVICE_TOKEN: "tok" } },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.TRANSFER_RECIPIENT_UNAVAILABLE",
        summary: "Local workspace sessions are unavailable",
      },
    });
  });

  it("maps an ambiguous recipient workspace to AUTH.WORKSPACE_AMBIGUOUS", async () => {
    vi.mocked(resolveRecipientWorkspaceSession).mockRejectedValue(
      new WorkspaceSelectionError("ambiguous", "Labs", [
        { id: "ws_2", name: "Labs", credentialWorkspaceId: "cred_2" },
        { id: "ws_3", name: "Labs", credentialWorkspaceId: "cred_3" },
      ] as never),
    );
    const result = await makeCli(fakeClient()).run(
      [
        "project",
        "transfer",
        "proj_1",
        "--to-workspace",
        "Labs",
        "--confirm",
        "proj_1",
        "--json",
      ],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "AUTH.WORKSPACE_AMBIGUOUS",
        summary: "Workspace name is ambiguous",
      },
    });
  });

  it("maps an unauthenticated recipient workspace to AUTH.WORKSPACE_NOT_AUTHENTICATED", async () => {
    vi.mocked(resolveRecipientWorkspaceSession).mockRejectedValue(
      new RecipientSessionInvalidError({ workspaceRef: "Labs" } as never),
    );
    const result = await makeCli(fakeClient()).run(
      [
        "project",
        "transfer",
        "proj_1",
        "--to-workspace",
        "Labs",
        "--confirm",
        "proj_1",
        "--json",
      ],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "AUTH.WORKSPACE_NOT_AUTHENTICATED",
        summary: "Workspace is not authenticated",
      },
    });
  });

  it("refuses to transfer without consent in a non-interactive run", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "transfer", "proj_1", "--recipient-token", "tok", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
  });

  it("refuses to transfer when --yes stands in for consent", async () => {
    const result = await makeCli(fakeClient()).run(
      [
        "project",
        "transfer",
        "proj_1",
        "--recipient-token",
        "tok",
        "--yes",
        "--json",
      ],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
  });

  it("transfers when the typed answer is the project id", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "transfer", "proj_1", "--recipient-token", "tok"],
      {
        cwd: await tempCwd(),
        answers: ["proj_1"],
        isTty: { stdin: true, stdout: true },
      },
    );

    expect(result.exitCode).toBe(0);
    expect(result.presented?.data).toMatchObject({ project: { id: "proj_1" } });
  });

  it("fails when the typed answer is not the project id", async () => {
    const result = await makeCli(fakeClient()).run(
      ["project", "transfer", "proj_1", "--recipient-token", "tok", "--json"],
      {
        cwd: await tempCwd(),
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

  it("maps a rejected transfer to PROJECT.TRANSFER_REJECTED", async () => {
    const result = await makeCli(
      fakeClient({
        post: () => ({
          error: { error: { message: "The recipient token is invalid." } },
          response: new Response(null, { status: 400 }),
        }),
      }),
    ).run(
      [
        "project",
        "transfer",
        "proj_1",
        "--recipient-token",
        "tok",
        "--confirm",
        "proj_1",
        "--json",
      ],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.TRANSFER_REJECTED",
        summary: "Project transfer was rejected",
        why: "The recipient token is invalid.",
      },
    });
  });

  it("returns the transfer result unchanged in json mode", async () => {
    const result = await makeCli(fakeClient()).run(
      [
        "project",
        "transfer",
        "proj_1",
        "--recipient-token",
        "tok",
        "--confirm",
        "proj_1",
        "--json",
      ],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "project.transfer",
      result: {
        workspace: { id: "ws_1" },
        project: { id: "proj_1" },
        recipient: { source: "recipient-token" },
        link: { changed: false },
      },
      nextActions: [],
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(fakeClient(), false).run([
      "project",
      "transfer",
      "proj_1",
      "--recipient-token",
      "tok",
      "--confirm",
      "proj_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("project commands given an address", () => {
  const ADDRESSED_PROJECTS = [
    { ...API_PROJECTS[0], logicalId: "billing" },
    { ...API_PROJECTS[1], logicalId: null },
  ];

  function addressedClient(deleted: string[] = [], posted: string[] = []) {
    return fakeClient({
      get: (apiPath, init) => {
        if (apiPath !== "/v1/projects") {
          return undefined;
        }
        const logicalId = (
          init as { params?: { query?: { logicalId?: string } } } | undefined
        )?.params?.query?.logicalId;
        return {
          data: {
            data:
              logicalId === undefined
                ? ADDRESSED_PROJECTS
                : ADDRESSED_PROJECTS.filter(
                    (project) => project.logicalId === logicalId,
                  ),
            pagination: { hasMore: false, nextCursor: null },
          },
        };
      },
      del: (_apiPath, init) => {
        deleted.push(
          (init as { params: { path: { id: string } } }).params.path.id,
        );
        return { data: {} };
      },
      post: (apiPath, init) => {
        posted.push(
          `${apiPath} ${(init as { params: { path: { id: string } } }).params.path.id}`,
        );
        return { data: { data: {} } };
      },
    });
  }

  it("deletes the Project the app name names, with the address as the consent token", async () => {
    const deleted: string[] = [];
    const result = await makeCli(addressedClient(deleted)).run(
      ["project", "delete", "@billing", "--confirm", "@billing"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(result.presented?.data).toMatchObject({
      project: { id: "proj_1", name: "Billing" },
    });
    expect(deleted).toEqual(["proj_1"]);
  });

  it("refuses the project id as consent when the subject was an address", async () => {
    const deleted: string[] = [];
    const result = await makeCli(addressedClient(deleted)).run(
      ["project", "delete", "@billing", "--confirm", "proj_1", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "CLI.CONSENT_REQUIRED",
        meta: { consentToken: "@billing" },
      },
    });
    expect(deleted).toEqual([]);
  });

  it("refuses an environment on a Project's address and deletes nothing", async () => {
    const deleted: string[] = [];
    const result = await makeCli(addressedClient(deleted)).run(
      [
        "project",
        "delete",
        "@pr-42:billing",
        "--confirm",
        "@pr-42:billing",
        "--json",
      ],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "ADDRESS.ENVIRONMENT_NOT_ALLOWED",
        meta: { address: "@pr-42:billing" },
      },
    });
    expect(deleted).toEqual([]);
  });

  it("refuses the address of something inside the app and deletes nothing", async () => {
    const deleted: string[] = [];
    const result = await makeCli(addressedClient(deleted)).run(
      [
        "project",
        "delete",
        "@billing.api",
        "--confirm",
        "@billing.api",
        "--json",
      ],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "ADDRESS.WRONG_KIND", meta: { expected: "project" } },
    });
    expect(deleted).toEqual([]);
  });

  it("names the Project in the consent question when given an address", async () => {
    const result = await makeCli(addressedClient()).run(
      ["project", "delete", " @billing ", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "CLI.CONSENT_REQUIRED",
        why: expect.stringContaining('Project "Billing" (proj_1)'),
        meta: { consentToken: "@billing" },
      },
    });
  });

  it("transfers the Project an address names, with the address as the consent token", async () => {
    const posted: string[] = [];
    const result = await makeCli(addressedClient([], posted)).run(
      [
        "project",
        "transfer",
        "@billing",
        "--recipient-token",
        "tok_recipient",
        "--confirm",
        "@billing",
      ],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(posted).toEqual(["/v1/projects/{id}/transfer proj_1"]);
  });

  it("refuses an environment on a transfer's address and transfers nothing", async () => {
    const posted: string[] = [];
    const result = await makeCli(addressedClient([], posted)).run(
      [
        "project",
        "transfer",
        "@pr-42:billing",
        "--recipient-token",
        "tok_recipient",
        "--confirm",
        "@pr-42:billing",
        "--json",
      ],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "ADDRESS.ENVIRONMENT_NOT_ALLOWED" },
    });
    expect(posted).toEqual([]);
  });

  it("shows the Project an address names", async () => {
    const result = await makeCli(addressedClient()).run(
      ["project", "show", "@billing", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(0);
    printedResult(result.stdout);
    expect(result.envelope).toMatchObject({
      ok: true,
      result: { project: { id: "proj_1", name: "Billing" } },
    });
  });

  it("links this directory to the Project an address names", async () => {
    const cwd = await tempCwd();
    const result = await makeCli(addressedClient()).run(
      ["project", "link", "@billing"],
      { cwd },
    );

    expect(result.exitCode).toBe(0);
    expect(
      JSON.parse(
        await readFile(path.join(cwd, ".prisma", "local.json"), "utf8"),
      ),
    ).toMatchObject({ projectId: "proj_1" });
  });

  it("reports an app no Project was deployed for as not found", async () => {
    const result = await makeCli(addressedClient()).run(
      ["project", "show", "@storefront", "--json"],
      { cwd: await tempCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "ADDRESS.NOT_FOUND", meta: { app: "storefront" } },
    });
  });
});

/** Data lines are fields the engine escapes, so a value holding a tab or
 *  a newline stays one field on one line. */
describe("data lines escape tabs and newlines", () => {
  const AWKWARD = "Bill\ting\nCo\\";
  const ESCAPED = "Bill\\ting\\nCo\\\\";

  it("in a list", async () => {
    const cwd = await tempCwd();
    const result = await makeCli(
      fakeClient({
        projects: [{ ...API_PROJECTS[0], name: AWKWARD }],
      }),
    ).run(["project", "list"], { cwd });
    expect(result.presented?.presentation.stdout).toEqual([
      `${ESCAPED}\tproj_1\tus-east-1`,
    ]);
  });

  it("in a show", async () => {
    const cwd = await tempCwd({ workspaceId: "ws_1", projectId: "proj_1" });
    const result = await makeCli(
      fakeClient({
        projects: [{ ...API_PROJECTS[0], name: AWKWARD }],
      }),
    ).run(["project", "show"], { cwd, env: { HOME: "/nowhere" } });
    expect(result.presented?.presentation.stdout).toContain(
      `project\t${ESCAPED}`,
    );
  });

  it("in a one-value line", async () => {
    const cwd = await tempCwd();
    const result = await makeCli(
      fakeClient({
        post: () => ({
          data: { data: { id: AWKWARD, name: "my-app", defaultRegion: null } },
        }),
      }),
    ).run(["project", "create", "my-app"], { cwd });
    expect(result.presented?.presentation.stdout).toEqual([ESCAPED]);
  });
});

describe("prisma project env on a branch in a custom variable group", () => {
  /** A preview branch whose name a custom group's rule matches: its
   *  services receive the custom group's variables, not preview's. */
  const stagingBranch = {
    id: "br_staging",
    gitName: "staging",
    role: "preview" as const,
    isDefault: false,
    variableGroup: { id: "vgrp_1", name: "staging", class: "custom" },
  };

  it("env list --branch fails, and points to project variable list, instead of listing preview's keys", async () => {
    const result = await makeCli(
      envClient({
        branches: [stagingBranch],
        variables: [envRow({ id: "env_prev", class: "preview" })],
      }),
    ).run(
      [
        "project",
        "env",
        "list",
        "--branch",
        "staging",
        "--project",
        "Billing",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_BRANCH_IN_CUSTOM_GROUP",
        nextActions: [
          {
            kind: "run-command",
            command:
              "prisma project variable list --branch staging --project Billing",
          },
        ],
      },
    });
  });

  it("env add --branch suggests the custom group the branch receives", async () => {
    const result = await makeCli(
      envClient({ branches: [stagingBranch], variables: [] }),
    ).run(["project", "env", "add", "ONLY_HERE=1", "--branch", "staging"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    const actions = JSON.stringify(
      result.presented?.diagnostics.at(-1)?.nextActions,
    );
    expect(actions).toContain("prisma project variable list --group staging");
    expect(actions).toContain(
      "prisma project variable add KEY=<value> --group staging",
    );
    expect(actions).toContain(
      "prisma project variable update KEY=<value> --group staging",
    );
    expect(JSON.stringify(result.presented?.diagnostics)).not.toContain(
      "group create",
    );
  });

  it("env delete --branch points a missing key to project variable list, which can list the branch", async () => {
    const result = await makeCli(
      envClient({ branches: [stagingBranch], variables: [] }),
    ).run(
      [
        "project",
        "env",
        "delete",
        "GHOST",
        "--branch",
        "staging",
        "--project",
        "Billing",
        "--json",
      ],
      { cwd: await pinnedCwd() },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_VARIABLE_NOT_FOUND",
        nextActions: [
          { kind: "user-choice" },
          {
            kind: "run-command",
            command:
              "prisma project variable list --branch staging --project Billing",
          },
        ],
      },
    });
  });

  it("env add --file --branch points a failed import to project variable list", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\nB=2\n", "utf8");
    const result = await makeCli(
      envClient({
        branches: [stagingBranch],
        variables: [],
        failWriteFor: "B",
      }),
    ).run(
      [
        "project",
        "env",
        "add",
        "--file",
        ".env",
        "--branch",
        "staging",
        "--json",
      ],
      { cwd },
    );

    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.ENV_FILE_APPLY_FAILED",
        nextActions: expect.arrayContaining([
          expect.objectContaining({
            command: "prisma project variable list --branch staging",
          }),
        ]),
      },
    });
    expect(JSON.stringify(result.envelope)).not.toContain(
      "prisma project env list --branch staging",
    );
  });

  it("env add --branch does not warn that the key is missing from preview", async () => {
    const result = await makeCli(
      envClient({ branches: [stagingBranch], variables: [] }),
    ).run(["project", "env", "add", "ONLY_HERE=1", "--branch", "staging"], {
      cwd: await pinnedCwd(),
    });

    expect(result.exitCode).toBe(0);
    expect(
      result.presented?.diagnostics.map((diagnostic) => diagnostic.code),
    ).toEqual(["PROJECT.ENV_OVERRIDE_SOON_DEPRECATED"]);
  });

  it("env add --file --branch does not warn that the keys are missing from preview", async () => {
    const cwd = await pinnedCwd();
    await writeFile(path.join(cwd, ".env"), "A=1\nB=2\n", "utf8");
    const result = await makeCli(
      envClient({ branches: [stagingBranch], variables: [] }),
    ).run(["project", "env", "add", "--file", ".env", "--branch", "staging"], {
      cwd,
    });

    expect(result.exitCode).toBe(0);
    expect(
      result.presented?.diagnostics.map((diagnostic) => diagnostic.code),
    ).toEqual(["PROJECT.ENV_OVERRIDE_SOON_DEPRECATED"]);
  });
});

describe("the commands the env deprecation warnings suggest", () => {
  it("quote the project and the branch for the shell", () => {
    const branch = { kind: "branch", branchName: "feature/$USER" } as const;

    expect(envDeprecationDiagnostic("list", branch, "My App").summary).toBe(
      "`prisma project env` will soon be deprecated. Use `prisma project variable list --branch 'feature/$USER' --project 'My App'` instead.",
    );
  });

  it("suggest a group for the branch, and warn that it then receives only that group's variables", () => {
    const diagnostic = envDeprecationDiagnostic(
      "add",
      { kind: "branch", branchName: "feature/foo" },
      undefined,
    );
    const createAction = diagnostic.nextActions[0]?.label ?? "";

    expect(createAction.indexOf("variable list --branch")).toBeLessThan(
      createAction.indexOf("variable group create"),
    );

    expect(diagnostic.nextActions).toEqual([
      {
        kind: "user-choice",
        label:
          "Give this branch its own variable group. First list the keys it receives now: `prisma project variable list --branch feature/foo`. Then create the group: `prisma project variable group create <group-name> --equals feature/foo`. From then on the branch receives only that group's variables, so add every key it needs before its next deploy. Values are never shown, so take each value from where you keep it.",
      },
      {
        kind: "user-choice",
        label:
          "Add a variable to the group: `prisma project variable add KEY=<value> --group <group-name>`.",
      },
      {
        kind: "user-choice",
        label:
          "For a value that only one service reads, set a service variable on the service's Variables page in Console.",
      },
    ]);
  });

  it("suggest the custom group a branch already receives, instead of a new one", () => {
    const diagnostic = envDeprecationDiagnostic(
      "add",
      { kind: "branch", branchName: "staging" },
      "My App",
      { name: "staging", class: "custom" },
    );

    expect(JSON.stringify(diagnostic)).not.toContain("group create");
    expect(diagnostic.nextActions).toEqual([
      {
        kind: "user-choice",
        label:
          "This branch receives the custom group `staging`, so a key in that group reaches every branch that receives it. List the group's keys first: `prisma project variable list --group staging --project 'My App'`.",
      },
      {
        kind: "user-choice",
        label:
          "Add a key the group does not have: `prisma project variable add KEY=<value> --group staging --project 'My App'`.",
      },
      {
        kind: "user-choice",
        label:
          "Change a key the group has: `prisma project variable update KEY=<value> --group staging --project 'My App'`. This changes the value for every branch that receives the group.",
      },
      {
        kind: "user-choice",
        label:
          "For a value that only one service reads, set a service variable on the service's Variables page in Console.",
      },
    ]);
  });

  it("name the group a branch receives when a group rule cannot hold the branch's name", () => {
    const diagnostic = envDeprecationDiagnostic(
      "add",
      { kind: "branch", branchName: "feature/$USER" },
      "My App",
      { name: "preview", class: "preview" },
    );

    expect(diagnostic.nextActions.map((action) => action.label)).toEqual([
      "A group rule cannot name this branch: its name has characters a rule does not allow. To give it a value, add the key to the group it receives, `preview`, so the key also reaches every other branch that receives that group. `prisma project variable list --branch 'feature/$USER' --project 'My App'` shows the group and the keys the branch receives.",
      "Add a key the group does not have: `prisma project variable add KEY=<value> --group preview --project 'My App'`.",
      "Change a key the group has: `prisma project variable update KEY=<value> --group preview --project 'My App'`. This changes the value for every branch that receives the group.",
      "For a value that only one service reads, set a service variable on the service's Variables page in Console.",
    ]);
  });

  it("suggest no group for a branch whose name a group rule cannot hold", () => {
    const diagnostic = envDeprecationDiagnostic(
      "add",
      { kind: "branch", branchName: "feature/$USER" },
      "My App",
    );

    expect(JSON.stringify(diagnostic)).not.toContain("group create");
    expect(diagnostic.nextActions).toEqual([
      {
        kind: "user-choice",
        label:
          "A group rule cannot name this branch: its name has characters a rule does not allow. To give it a value, add the key to the group it receives, so the key also reaches every other branch that receives that group. `prisma project variable list --branch 'feature/$USER' --project 'My App'` shows the group and the keys the branch receives.",
      },
      {
        kind: "user-choice",
        label:
          "Add a key the group does not have: `prisma project variable add KEY=<value> --group <group-name> --project 'My App'`.",
      },
      {
        kind: "user-choice",
        label:
          "Change a key the group has: `prisma project variable update KEY=<value> --group <group-name> --project 'My App'`. This changes the value for every branch that receives the group.",
      },
      {
        kind: "user-choice",
        label:
          "For a value that only one service reads, set a service variable on the service's Variables page in Console.",
      },
    ]);
  });
});

describe("prisma project env add --help", () => {
  it("shows reading a value from the shell without putting it on a command line", async () => {
    const result = await makeCli(envClient()).run([
      "project",
      "env",
      "add",
      "--help",
    ]);

    expect(result.stdout).toContain(
      "$ IFS= read -rs API_URL && export API_URL && prisma-test project env add API_URL --project proj_123 --role preview",
    );
    expect(result.stdout).not.toContain("API_URL=");
  });
});
