import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { printedResult } from "./helpers/printed-result";

import {
  makeServiceCli,
  page,
  presentedSummary,
  type RawService,
  type Routes,
  readFlowRoutes,
  SERVICE,
} from "./service-testkit";

function blocks(presented: unknown) {
  const value = presented as
    | { presentation: { human: Array<{ kind: string }> } }
    | undefined;
  return value?.presentation.human ?? [];
}

/** What POST /v1/apps answers with: a service that exists but has never
 *  been deployed, so it names no live deployment and its endpoint domain
 *  does not resolve yet. */
const CREATED: RawService = {
  id: "svc_new",
  name: "worker",
  region: { id: "eu-central-1" },
  branchId: "br_1",
  latestDeploymentId: null,
  appEndpointDomain: "worker.prisma.app",
};

interface CreateHarness {
  routes: Routes;
  bodies: unknown[];
}

function createRoutes(overrides: Routes = {}): CreateHarness {
  const bodies: unknown[] = [];
  return {
    bodies,
    routes: readFlowRoutes({
      "GET /v1/apps": () => ({ data: page([]) }),
      "POST /v1/apps": (init) => {
        bodies.push(init.body);
        return { data: { data: CREATED } };
      },
      ...overrides,
    }),
  };
}

describe("prisma service create", () => {
  it("creates the service and presents it with no live url", async () => {
    const created = createRoutes();
    const harness = await makeServiceCli({ routes: created.routes });

    const result = await harness.cli.run(
      ["service", "create", "worker", "--project", "acme-app"],
      { cwd: harness.cwd, env: harness.env, isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    // One API call behind no progress reporting: the run streams nothing.
    expect(result.events).toEqual([]);
    expect(result.presented?.data).toEqual({
      project: { id: "proj_1", name: "acme-app" },
      branch: expect.objectContaining({ name: "main", role: "production" }),
      service: {
        id: "svc_new",
        name: "worker",
        region: "eu-central-1",
        liveVersionId: null,
        liveUrl: null,
      },
      existing: false,
    });
    expect(presentedSummary(result.presented)).toEqual({
      kind: "summary",
      status: "ok",
      text: "Created worker on main.",
    });
    // The created service carries "worker.prisma.app" already, and that
    // address serves nothing until the first deployment is promoted.
    expect(
      blocks(result.presented).find((block) => block.kind === "fields"),
    ).toEqual({
      kind: "fields",
      rows: [
        { label: "project", value: "proj_1" },
        { label: "branch", value: "main" },
        { label: "service", value: "worker" },
        { label: "id", value: "svc_new" },
        { label: "region", value: "eu-central-1" },
        { label: "live url", value: "not deployed" },
      ],
    });
  });

  it("prints the new service's id to a pipe", async () => {
    const created = createRoutes();
    const harness = await makeServiceCli({ routes: created.routes });

    const result = await harness.cli.run(
      ["service", "create", "worker", "--project", "acme-app"],
      { cwd: harness.cwd, env: harness.env },
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("svc_new\n");
  });

  it("sends exactly the four create-body fields the API takes", async () => {
    const created = createRoutes();
    const harness = await makeServiceCli({ routes: created.routes });

    await harness.cli.run(
      [
        "service",
        "create",
        "worker",
        "--project",
        "acme-app",
        "--region",
        "us-east-1",
        "--branch",
        "main",
      ],
      { cwd: harness.cwd, env: harness.env },
    );

    expect(created.bodies).toEqual([
      {
        projectId: "proj_1",
        branchId: "br_1",
        displayName: "worker",
        regionId: "us-east-1",
      },
    ]);
  });

  it("omits regionId when no region is given, letting the API default", async () => {
    const created = createRoutes();
    const harness = await makeServiceCli({ routes: created.routes });

    await harness.cli.run(
      ["service", "create", "worker", "--project", "acme-app"],
      { cwd: harness.cwd, env: harness.env },
    );

    expect(created.bodies).toEqual([
      { projectId: "proj_1", branchId: "br_1", displayName: "worker" },
    ]);
  });

  it("without --branch, creates the service on the default branch, not on a branch named main", async () => {
    const branches = [
      {
        id: "br_main_preview",
        gitName: "main",
        isDefault: false,
        role: "preview",
      },
      { id: "br_trunk", gitName: "trunk", isDefault: true, role: "production" },
    ];
    const created = createRoutes({
      "GET /v1/projects/{projectId}/branches": (init) => {
        const gitName = init.params?.query?.gitName;
        return {
          data: page(
            gitName === undefined
              ? branches
              : branches.filter((branch) => branch.gitName === gitName),
          ),
        };
      },
    });
    const harness = await makeServiceCli({ routes: created.routes });

    const result = await harness.cli.run(
      ["service", "create", "worker", "--project", "acme-app"],
      { cwd: harness.cwd, env: harness.env, isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(created.bodies).toEqual([
      expect.objectContaining({ branchId: "br_trunk" }),
    ]);
    expect(result.presented?.data).toMatchObject({ branch: { name: "trunk" } });
  });

  it("without --branch, on a project with no branches, creates a branch named main", async () => {
    const createdBranches: unknown[] = [];
    const created = createRoutes({
      "GET /v1/projects/{projectId}/branches": () => ({ data: page([]) }),
      "POST /v1/projects/{projectId}/branches": (init) => {
        createdBranches.push(init.body);
        return {
          data: {
            data: {
              id: "br_new",
              gitName: "main",
              isDefault: true,
              role: "production",
            },
          },
        };
      },
    });
    const harness = await makeServiceCli({ routes: created.routes });

    const result = await harness.cli.run(
      ["service", "create", "worker", "--project", "acme-app"],
      { cwd: harness.cwd, env: harness.env, isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(createdBranches).toEqual([{ gitName: "main" }]);
    expect(created.bodies).toEqual([
      expect.objectContaining({ branchId: "br_new" }),
    ]);
  });

  it("with --branch naming a branch the project does not have, creates it under the typed name", async () => {
    const createdBranches: unknown[] = [];
    const branches = [
      { id: "br_1", gitName: "main", isDefault: true, role: "production" },
    ];
    const created = createRoutes({
      "GET /v1/projects/{projectId}/branches": (init) => {
        const gitName = init.params?.query?.gitName;
        return {
          data: page(
            gitName === undefined
              ? branches
              : branches.filter((branch) => branch.gitName === gitName),
          ),
        };
      },
      "POST /v1/projects/{projectId}/branches": (init) => {
        createdBranches.push(init.body);
        return {
          data: {
            data: {
              id: "br_feature",
              gitName: "feature",
              isDefault: false,
              role: "preview",
            },
          },
        };
      },
    });
    const harness = await makeServiceCli({ routes: created.routes });

    const result = await harness.cli.run(
      [
        "service",
        "create",
        "worker",
        "--project",
        "acme-app",
        "--branch",
        "feature",
      ],
      { cwd: harness.cwd, env: harness.env, isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(createdBranches).toEqual([{ gitName: "feature" }]);
    expect(created.bodies).toEqual([
      expect.objectContaining({ branchId: "br_feature" }),
    ]);
    expect(result.presented?.data).toMatchObject({
      branch: { name: "feature" },
    });
  });

  it("without --branch, on a project whose branches include no default, refuses instead of using main", async () => {
    const created = createRoutes({
      "GET /v1/projects/{projectId}/branches": () => ({
        data: page([
          {
            id: "br_main_preview",
            gitName: "main",
            isDefault: false,
            role: "preview",
          },
        ]),
      }),
    });
    const harness = await makeServiceCli({ routes: created.routes });

    const result = await harness.cli.run(
      ["service", "create", "worker", "--project", "acme-app", "--json"],
      { cwd: harness.cwd, env: harness.env },
    );

    const frame = result.envelope;
    if (frame === undefined || frame.ok) {
      throw new Error("expected an errored envelope");
    }
    expect(result.exitCode).toBe(2);
    expect(frame.error).toMatchObject({
      code: "SERVICE.DEFAULT_BRANCH_MISSING",
      meta: { projectId: "proj_1" },
      nextActions: [
        { kind: "user-choice" },
        {
          kind: "run-command",
          command: "prisma branch list --project proj_1",
        },
      ],
    });
    expect(created.bodies).toEqual([]);
  });

  it("writes no service selection into the local state store", async () => {
    const created = createRoutes();
    const harness = await makeServiceCli({ routes: created.routes });

    await harness.cli.run(
      ["service", "create", "worker", "--project", "acme-app"],
      { cwd: harness.cwd, env: harness.env },
    );

    await expect(
      readFile(path.join(harness.stateDir, "state.json"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reports the existing service when the name is already taken", async () => {
    const taken: RawService = { ...SERVICE, name: "worker", id: "svc_taken" };
    const created = createRoutes({
      "GET /v1/apps": () => ({ data: page([taken]) }),
      "POST /v1/apps": () => ({
        error: { error: { message: "already exists" } },
        status: 409,
      }),
    });
    const harness = await makeServiceCli({ routes: created.routes });

    const result = await harness.cli.run(
      ["service", "create", "worker", "--project", "acme-app"],
      { cwd: harness.cwd, env: harness.env, isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(result.presented?.data).toMatchObject({
      service: { id: "svc_taken", name: "worker" },
      existing: true,
    });
    expect(presentedSummary(result.presented)).toEqual({
      kind: "summary",
      status: "info",
      text: "worker already exists on main; showing it.",
    });
  });

  it("settles an empty name as SERVICE.NAME_REQUIRED with exit 2", async () => {
    const created = createRoutes();
    const harness = await makeServiceCli({ routes: created.routes });

    const result = await harness.cli.run(
      ["service", "create", "   ", "--project", "acme-app", "--json"],
      { cwd: harness.cwd, env: harness.env },
    );

    expect(result.exitCode).toBe(2);
    const frame = result.envelope;
    if (frame === undefined || frame.ok) {
      throw new Error("expected an errored envelope");
    }
    expect(frame.error.code).toBe("SERVICE.NAME_REQUIRED");
    expect(created.bodies).toEqual([]);
  });

  it("settles an API refusal as SERVICE.DEPLOY_FAILED with exit 2", async () => {
    const created = createRoutes({
      "POST /v1/apps": () => ({
        error: { error: { message: "quota exceeded" } },
        status: 400,
      }),
    });
    const harness = await makeServiceCli({ routes: created.routes });

    const result = await harness.cli.run(
      ["service", "create", "worker", "--project", "acme-app", "--json"],
      { cwd: harness.cwd, env: harness.env },
    );

    expect(result.exitCode).toBe(2);
    const frame = result.envelope;
    if (frame === undefined || frame.ok) {
      throw new Error("expected an errored envelope");
    }
    expect(frame.error.code).toBe("SERVICE.DEPLOY_FAILED");
    expect(frame.error.summary).toBe("Failed to create service");
  });

  it("emits the completed json envelope with commandId service.create", async () => {
    const created = createRoutes();
    const harness = await makeServiceCli({ routes: created.routes });

    const result = await harness.cli.run(
      ["service", "create", "worker", "--project", "acme-app", "--json"],
      { cwd: harness.cwd, env: harness.env },
    );

    expect(result.exitCode).toBe(0);
    printedResult(result.stdout);
    const frame = result.envelope;
    if (frame === undefined || !frame.ok) {
      throw new Error("expected a completed envelope");
    }
    expect(frame.commandId).toBe("service.create");
    expect(frame.result).toMatchObject({
      project: { id: "proj_1", name: "acme-app" },
      branch: { name: "main" },
      service: { id: "svc_new", name: "worker" },
      changed: true,
    });
    // No live url and no live version until the first promote: left out
    // of the JSON a script reads.
    expect(printedResult(result.stdout).service).toEqual({
      id: "svc_new",
      name: "worker",
      region: "eu-central-1",
    });
  });

  it("fails early with the engine sign-in error when unauthenticated", async () => {
    const created = createRoutes();
    const harness = await makeServiceCli({
      routes: created.routes,
      authenticated: false,
    });

    const result = await harness.cli.run(
      ["service", "create", "worker", "--project", "acme-app"],
      { cwd: harness.cwd, env: harness.env, isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("CLI.CREDENTIALS_REQUIRED");
  });
});
