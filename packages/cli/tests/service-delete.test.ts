import { describe, expect, it } from "vitest";

import { printedResult } from "./helpers/printed-result";
import {
  makeServiceCli,
  page,
  presentedSummary,
  releaseRoutes,
  trunkDefaultBranchRoutes,
} from "./service-testkit";

const INTERACTIVE = { stdin: true, stdout: true, stderr: true };

describe("prisma service delete", () => {
  it("deletes the service once consent is granted", async () => {
    const harness = await makeServiceCli({ routes: releaseRoutes() });

    const result = await harness.cli.run(
      ["service", "delete", "--project", "acme-app", "hello-world"],
      {
        cwd: harness.cwd,
        env: harness.env,
        isTty: INTERACTIVE,
        answers: ["hello-world"],
      },
    );

    expect(result.exitCode).toBe(0);
    expect(result.presented?.data).toEqual({
      project: { id: "proj_1", name: "acme-app" },
      branch: expect.objectContaining({ name: "main", role: "production" }),
      service: { id: "svc_1", name: "hello-world" },
      deleted: true,
      versionsDeleted: 2,
    });
    expect(presentedSummary(result.presented)).toEqual({
      kind: "summary",
      status: "ok",
      text: "Deleted hello-world and every version it owned from branch main.",
    });
    // The service is gone, so nothing service-scoped can run next;
    // listing what remains is all that is left to suggest.
    expect(result.presented?.presentation.next).toEqual([
      {
        kind: "run-command",
        label: "List remaining services",
        command: "prisma service list",
      },
    ]);
  });

  it("emits the delete step around the teardown progress and the deleted status", async () => {
    const harness = await makeServiceCli({ routes: releaseRoutes() });

    const result = await harness.cli.run(
      ["service", "delete", "--project", "acme-app", "hello-world"],
      {
        cwd: harness.cwd,
        env: harness.env,
        isTty: INTERACTIVE,
        answers: ["hello-world"],
      },
    );

    expect(result.events[0]).toEqual({ kind: "step-started", step: "delete" });
    expect(result.events[1]).toEqual({
      kind: "status",
      subject: "hello-world",
      status: "deleting",
    });
    expect(result.events).toContainEqual({
      kind: "progress",
      step: "delete-versions",
      completed: 2,
      total: 2,
    });
    expect(result.events).toContainEqual({
      kind: "status",
      subject: "hello-world",
      status: "deleted",
      from: "deleting",
    });
    expect(result.events.at(-1)).toEqual({
      kind: "step-finished",
      step: "delete",
      outcome: "ok",
    });
  });

  it("emits the completed json envelope with commandId service.delete", async () => {
    const harness = await makeServiceCli({ routes: releaseRoutes() });

    const result = await harness.cli.run(
      ["service", "delete", "--project", "acme-app", "hello-world", "--json"],
      {
        cwd: harness.cwd,
        env: harness.env,
        isTty: INTERACTIVE,
        answers: ["hello-world"],
      },
    );

    expect(result.exitCode).toBe(0);
    printedResult(result.stdout);
    const frame = result.envelope;
    if (frame === undefined || !frame.ok) {
      throw new Error("expected a completed envelope");
    }
    expect(frame.commandId).toBe("service.delete");
    expect(frame.result).toMatchObject({
      service: { id: "svc_1", name: "hello-world" },
      versionsDeleted: 2,
    });
    expect(frame.result).not.toHaveProperty("deleted");
  });

  it("settles a mistyped consent token as the engine mismatch error", async () => {
    const harness = await makeServiceCli({ routes: releaseRoutes() });

    const result = await harness.cli.run(
      ["service", "delete", "--project", "acme-app", "hello-world"],
      {
        cwd: harness.cwd,
        env: harness.env,
        isTty: INTERACTIVE,
        answers: ["not-the-service"],
      },
    );

    expect(result.exitCode).toBe(2);
    expect(result.events).toEqual([]);
  });

  it("settles non-interactive runs with the engine consent error", async () => {
    const harness = await makeServiceCli({ routes: releaseRoutes() });

    const result = await harness.cli.run(
      ["service", "delete", "--project", "acme-app", "hello-world", "--json"],
      { cwd: harness.cwd, env: harness.env },
    );

    expect(result.exitCode).toBe(2);
    const frame = result.envelope;
    if (frame === undefined || frame.ok) {
      throw new Error("expected an errored envelope");
    }
    expect(frame.error.code).toBe("CLI.CONSENT_REQUIRED");
  });

  it("grants non-interactively when --confirm carries the service name", async () => {
    const harness = await makeServiceCli({ routes: releaseRoutes() });

    const result = await harness.cli.run(
      [
        "service",
        "delete",
        "--project",
        "acme-app",
        "hello-world",
        "--confirm",
        "hello-world",
      ],
      { cwd: harness.cwd, env: harness.env },
    );

    expect(result.exitCode).toBe(0);
    expect(result.presented?.data).toMatchObject({ deleted: true });
  });

  it("emits the completed json envelope for a --confirm deletion", async () => {
    const harness = await makeServiceCli({ routes: releaseRoutes() });

    const result = await harness.cli.run(
      [
        "service",
        "delete",
        "--project",
        "acme-app",
        "hello-world",
        "--confirm",
        "hello-world",
        "--json",
      ],
      { cwd: harness.cwd, env: harness.env },
    );

    expect(result.exitCode).toBe(0);
    printedResult(result.stdout);
    const frame = result.envelope;
    if (frame === undefined || !frame.ok) {
      throw new Error("expected a completed envelope");
    }
    expect(frame.commandId).toBe("service.delete");
    expect(frame.result).toMatchObject({
      service: { id: "svc_1", name: "hello-world" },
    });
    expect(frame.result).not.toHaveProperty("deleted");
  });

  it("refuses a --confirm value that is not the service name", async () => {
    const harness = await makeServiceCli({ routes: releaseRoutes() });

    const result = await harness.cli.run(
      [
        "service",
        "delete",
        "--project",
        "acme-app",
        "hello-world",
        "--confirm",
        "some-other-service",
        "--json",
      ],
      { cwd: harness.cwd, env: harness.env },
    );

    expect(result.exitCode).toBe(2);
    const frame = result.envelope;
    if (frame === undefined || frame.ok) {
      throw new Error("expected an errored envelope");
    }
    expect(frame.error.code).toBe("CLI.CONSENT_REQUIRED");
    expect(frame.error.why).toBe(
      'Delete Service "hello-world" (svc_1) in production (branch main) and every version it owns?',
    );
    expect(frame.error.meta).toMatchObject({
      consentToken: "hello-world",
    });
  });

  it("never lets --yes alone grant the deletion", async () => {
    const harness = await makeServiceCli({ routes: releaseRoutes() });

    const result = await harness.cli.run(
      [
        "service",
        "delete",
        "--project",
        "acme-app",
        "hello-world",
        "--yes",
        "--json",
      ],
      { cwd: harness.cwd, env: harness.env, isTty: INTERACTIVE },
    );

    expect(result.exitCode).toBe(2);
    const frame = result.envelope;
    if (frame === undefined || frame.ok) {
      throw new Error("expected an errored envelope");
    }
    expect(frame.error.code).toBe("CLI.CONSENT_REQUIRED");
  });

  it("rejects an empty --branch instead of falling back to the inferred branch", async () => {
    const harness = await makeServiceCli({ routes: releaseRoutes() });

    const result = await harness.cli.run(
      [
        "service",
        "delete",
        "--project",
        "acme-app",
        "hello-world",
        "--branch",
        "",
        "--json",
      ],
      { cwd: harness.cwd, env: harness.env },
    );

    expect(result.exitCode).toBe(2);
    const frame = result.envelope;
    if (frame === undefined || frame.ok) {
      throw new Error("expected an errored envelope");
    }
    expect(frame.error.code).toBe("SERVICE.BRANCH_INVALID");
  });

  it("settles a failing teardown as SERVICE.DELETE_FAILED after a failed step", async () => {
    const harness = await makeServiceCli({
      routes: releaseRoutes({
        "DELETE /v1/apps/{appId}": () => ({
          error: { error: { message: "boom" } },
          status: 500,
        }),
      }),
    });

    const result = await harness.cli.run(
      ["service", "delete", "--project", "acme-app", "hello-world", "--json"],
      {
        cwd: harness.cwd,
        env: harness.env,
        isTty: INTERACTIVE,
        answers: ["hello-world"],
      },
    );

    expect(result.exitCode).toBe(2);
    expect(result.events.at(-1)).toEqual({
      kind: "step-finished",
      step: "delete",
      outcome: "failed",
    });
    const frame = result.envelope;
    if (frame === undefined || frame.ok) {
      throw new Error("expected an errored envelope");
    }
    expect(frame.error.code).toBe("SERVICE.DELETE_FAILED");
  });

  it("requires a service argument, interactive terminals included", async () => {
    const harness = await makeServiceCli({
      routes: releaseRoutes({ "GET /v1/apps": () => ({ data: page([]) }) }),
    });

    const result = await harness.cli.run(
      ["service", "delete", "--project", "acme-app", "--json"],
      { cwd: harness.cwd, env: harness.env, isTty: INTERACTIVE },
    );

    expect(result.exitCode).toBe(2);
    const frame = result.envelope;
    if (frame === undefined || frame.ok) {
      throw new Error("expected an errored envelope");
    }
    expect(frame.error.code).toBe("SERVICE.TARGET_REQUIRED");
    expect(frame.error.summary).toBe(
      'Command "service delete" requires a service',
    );
    expect(frame.nextActions).toEqual([
      {
        kind: "user-choice",
        label: "Pass the service id or name as the first argument.",
      },
      // Not `service version list`: that command resolves a service
      // before it lists anything, so it fails the same way this did.
      {
        kind: "run-command",
        label: "List services",
        command: "prisma service list",
      },
    ]);
  });

  it("without --branch, names the default branch, not a branch named main", async () => {
    const askedBranches: unknown[] = [];
    const harness = await makeServiceCli({
      routes: releaseRoutes(trunkDefaultBranchRoutes(askedBranches)),
    });
    const args = ["service", "delete", "--project", "acme-app", "hello-world"];

    const refused = await harness.cli.run([...args, "--json"], {
      cwd: harness.cwd,
      env: harness.env,
    });
    const frame = refused.envelope;
    if (frame === undefined || frame.ok) {
      throw new Error("expected an errored envelope");
    }
    expect(frame.error.why).toBe(
      'Delete Service "hello-world" (svc_1) in production (branch trunk) and every version it owns?',
    );

    const deleted = await harness.cli.run(
      [...args, "--confirm", "hello-world"],
      {
        cwd: harness.cwd,
        env: harness.env,
      },
    );
    expect(deleted.exitCode).toBe(0);
    expect(deleted.presented?.data).toMatchObject({
      branch: { name: "trunk" },
    });
    expect(askedBranches).toEqual(["trunk", "trunk"]);
  });

  it("with --branch naming the default branch, calls it production", async () => {
    const harness = await makeServiceCli({
      routes: releaseRoutes(trunkDefaultBranchRoutes([])),
    });

    const result = await harness.cli.run(
      [
        "service",
        "delete",
        "--project",
        "acme-app",
        "hello-world",
        "--branch",
        "trunk",
        "--json",
      ],
      { cwd: harness.cwd, env: harness.env },
    );

    const frame = result.envelope;
    if (frame === undefined || frame.ok) {
      throw new Error("expected an errored envelope");
    }
    expect(frame.error.why).toBe(
      'Delete Service "hello-world" (svc_1) in production (branch trunk) and every version it owns?',
    );
  });

  it("with --branch, stops on a failed branch listing without asking or deleting", async () => {
    const deletes: unknown[] = [];
    const harness = await makeServiceCli({
      routes: releaseRoutes({
        "GET /v1/projects/{projectId}/branches": () => ({
          error: { error: { message: "boom" } },
          status: 500,
        }),
        "DELETE /v1/apps/{appId}": (init) => {
          deletes.push(init.params?.path?.appId);
          return { data: { data: {} } };
        },
      }),
    });

    const result = await harness.cli.run(
      [
        "service",
        "delete",
        "--project",
        "acme-app",
        "hello-world",
        "--branch",
        "main",
        "--confirm",
        "hello-world",
        "--json",
      ],
      { cwd: harness.cwd, env: harness.env },
    );

    expect(result.exitCode).toBe(2);
    const frame = result.envelope;
    if (frame === undefined || frame.ok) {
      throw new Error("expected an errored envelope");
    }
    expect(frame.error.code).toBe("BRANCH.API_ERROR");
    expect(deletes).toEqual([]);
  });

  it("with a mistyped --branch, says the branch is missing and deletes nothing", async () => {
    const listings: unknown[] = [];
    const deletes: unknown[] = [];
    const harness = await makeServiceCli({
      routes: releaseRoutes({
        "GET /v1/apps": (init) => {
          listings.push(init.params?.query?.branchGitName);
          return { data: page([]) };
        },
        "DELETE /v1/apps/{appId}": (init) => {
          deletes.push(init.params?.path?.appId);
          return { data: { data: {} } };
        },
      }),
    });

    const result = await harness.cli.run(
      [
        "service",
        "delete",
        "--project",
        "acme-app",
        "hello-world",
        "--branch",
        "prodution",
        "--confirm",
        "hello-world",
        "--json",
      ],
      { cwd: harness.cwd, env: harness.env },
    );

    expect(result.exitCode).toBe(2);
    const frame = result.envelope;
    if (frame === undefined || frame.ok) {
      throw new Error("expected an errored envelope");
    }
    expect(frame.error).toMatchObject({
      code: "SERVICE.BRANCH_NOT_FOUND",
      summary: 'Project "acme-app" has no branch named "prodution"',
      meta: { projectId: "proj_1", branchName: "prodution" },
    });
    expect(listings).toEqual([]);
    expect(deletes).toEqual([]);
  });

  it("with --branch naming a preview branch, does not call it production", async () => {
    const harness = await makeServiceCli({
      routes: releaseRoutes(trunkDefaultBranchRoutes([])),
    });

    const result = await harness.cli.run(
      [
        "service",
        "delete",
        "--project",
        "acme-app",
        "hello-world",
        "--branch",
        "main",
        "--json",
      ],
      { cwd: harness.cwd, env: harness.env },
    );

    const frame = result.envelope;
    if (frame === undefined || frame.ok) {
      throw new Error("expected an errored envelope");
    }
    expect(frame.error.why).toBe(
      'Delete Service "hello-world" (svc_1) on branch main and every version it owns?',
    );
  });

  it("fails early with the engine sign-in error when unauthenticated", async () => {
    const harness = await makeServiceCli({
      authenticated: false,
      routes: releaseRoutes(),
    });

    const result = await harness.cli.run(
      ["service", "delete", "--project", "acme-app"],
      { cwd: harness.cwd, env: harness.env, isTty: INTERACTIVE },
    );

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("CLI.CREDENTIALS_REQUIRED");
  });
});
