/**
 * Happy paths for the `project variable` commands. The variable commands
 * write to the built-in `preview` group, which every project has. The
 * `group` commands create custom groups, which the API allows only in a
 * workspace with variable groups enabled. Each test writes its own key or
 * group in this file's scratch project, so a failure stays in its test.
 */
import { expect, it } from "vitest";

import type { CliRun } from "./harness";
import { scratchName } from "./harness";
import { useScratchProject } from "./scratch";
import { describeCommand } from "./suite";

const scratch = useScratchProject("vars");

const CUSTOM_GROUP_ID = /^vgrp_/;

interface VariableWriteResult {
  readonly project: { readonly id: string };
  readonly variableGroup: { readonly name: string };
  readonly variables: ReadonlyArray<{ readonly key: string }>;
}

interface VariableGroupResult {
  readonly project: { readonly id: string };
  readonly variableGroup: {
    readonly id: string;
    readonly name: string;
    readonly builtIn: boolean;
    readonly rule?: { readonly type: string; readonly value: string };
  };
}

async function addPreviewVariable(key: string, value: string): Promise<void> {
  await scratch.run([
    "project",
    "variable",
    "add",
    `${key}=${value}`,
    "--group",
    "preview",
    "--project",
    scratch.project().id,
  ]);
}

async function listPreviewKeys(): Promise<string[]> {
  const run = await scratch.run([
    "project",
    "variable",
    "list",
    "--group",
    "preview",
    "--project",
    scratch.project().id,
  ]);
  const result = run.envelope.result as {
    readonly items: ReadonlyArray<{ readonly key: string }>;
  };
  return result.items.map((item) => item.key);
}

/** Creates a custom group, and says what the workspace lacks when the API
 *  refuses because variable groups are not enabled for it. */
async function createGroup(name: string, prefix: string): Promise<CliRun> {
  const run = await scratch.run(
    [
      "project",
      "variable",
      "group",
      "create",
      name,
      "--starts-with",
      prefix,
      "--project",
      scratch.project().id,
    ],
    { expectOk: false },
  );
  if (run.envelope.error?.code === "VARIABLE.GROUPS_NOT_ENABLED") {
    throw new Error(
      "The e2e workspace does not have variable groups enabled. Grant the workspace that PRISMA_E2E_SERVICE_TOKEN belongs to the variable groups experimental feature (`jupiter`).",
    );
  }
  expect(run.envelope.ok, JSON.stringify(run.envelope.error)).toBe(true);
  return run;
}

describeCommand("project variable group list", () => {
  it("lists the built-in production and preview groups", async () => {
    const run = await scratch.run([
      "project",
      "variable",
      "group",
      "list",
      "--project",
      scratch.project().id,
    ]);
    const result = run.envelope.result as {
      readonly context: { readonly project: { readonly id: string } };
      readonly items: ReadonlyArray<{
        readonly name: string;
        readonly builtIn: boolean;
      }>;
      readonly count: number;
    };

    expect(result.context.project.id).toBe(scratch.project().id);
    expect(result.items.slice(0, 2)).toMatchObject([
      { name: "production", builtIn: true },
      { name: "preview", builtIn: true },
    ]);
    expect(result.count).toBe(result.items.length);
  });
});

describeCommand("project variable add", () => {
  it("adds a variable to the preview group", async () => {
    const key = "E2E_ADDED";
    const run = await scratch.run([
      "project",
      "variable",
      "add",
      `${key}=first`,
      "--group",
      "preview",
      "--project",
      scratch.project().id,
    ]);
    const result = run.envelope.result as VariableWriteResult;

    expect(result.project.id).toBe(scratch.project().id);
    expect(result.variableGroup.name).toBe("preview");
    expect(result.variables.map((variable) => variable.key)).toEqual([key]);
    expect(await listPreviewKeys()).toContain(key);
  });
});

describeCommand("project variable update", () => {
  it("replaces the value of a variable in the preview group", async () => {
    const key = "E2E_UPDATED";
    await addPreviewVariable(key, "first");

    const run = await scratch.run([
      "project",
      "variable",
      "update",
      `${key}=second`,
      "--group",
      "preview",
      "--project",
      scratch.project().id,
    ]);
    const result = run.envelope.result as VariableWriteResult;

    expect(result.variableGroup.name).toBe("preview");
    expect(result.variables.map((variable) => variable.key)).toEqual([key]);
  });
});

describeCommand("project variable list", () => {
  it("lists a group's keys, never its values", async () => {
    const key = "E2E_LISTED";
    await addPreviewVariable(key, "listed-value");

    const run = await scratch.run([
      "project",
      "variable",
      "list",
      "--group",
      "preview",
      "--project",
      scratch.project().id,
    ]);
    const result = run.envelope.result as {
      readonly context: { readonly variableGroup: { readonly name: string } };
      readonly items: ReadonlyArray<{
        readonly key: string;
        readonly source: string;
      }>;
      readonly count: number;
    };

    expect(result.context.variableGroup.name).toBe("preview");
    expect(result.items).toContainEqual(
      expect.objectContaining({ key, source: "group" }),
    );
    expect(result.count).toBe(result.items.length);
    expect(run.stdout).not.toContain("listed-value");
  });
});

describeCommand("project variable delete", () => {
  it("deletes a variable from the preview group", async () => {
    const key = "E2E_DELETED";
    await addPreviewVariable(key, "to-delete");

    const run = await scratch.run([
      "project",
      "variable",
      "delete",
      key,
      "--group",
      "preview",
      "--confirm",
      key,
      "--project",
      scratch.project().id,
    ]);
    const result = run.envelope.result as {
      readonly variable: { readonly key: string };
    };

    expect(result.variable.key).toBe(key);
    expect(await listPreviewKeys()).not.toContain(key);
  });
});

describeCommand("project variable group create", () => {
  it("creates a custom group with a starts-with rule", async () => {
    const name = scratchName("grp");
    const run = await createGroup(name, `${name}/`);
    const result = run.envelope.result as VariableGroupResult;

    expect(result.variableGroup).toMatchObject({
      name,
      builtIn: false,
      rule: { type: "startsWith", value: `${name}/` },
    });
    expect(result.variableGroup.id).toMatch(CUSTOM_GROUP_ID);
  });
});

describeCommand("project variable group update", () => {
  it("renames a custom group and changes its rule", async () => {
    const name = scratchName("grp");
    const renamed = scratchName("grp");
    await createGroup(name, `${name}/`);

    const run = await scratch.run([
      "project",
      "variable",
      "group",
      "update",
      name,
      "--name",
      renamed,
      "--equals",
      `${renamed}/main`,
      "--project",
      scratch.project().id,
    ]);
    const result = run.envelope.result as VariableGroupResult;

    expect(result.variableGroup).toMatchObject({
      name: renamed,
      rule: { type: "equals", value: `${renamed}/main` },
    });
  });
});

describeCommand("project variable group delete", () => {
  it("deletes a custom group", async () => {
    const name = scratchName("grp");
    await createGroup(name, `${name}/`);

    const run = await scratch.run([
      "project",
      "variable",
      "group",
      "delete",
      name,
      "--confirm",
      name,
      "--project",
      scratch.project().id,
    ]);
    const result = run.envelope.result as {
      readonly variableGroup: { readonly name: string };
    };

    expect(result.variableGroup.name).toBe(name);
    const listed = await scratch.run([
      "project",
      "variable",
      "group",
      "list",
      "--project",
      scratch.project().id,
    ]);
    const names = (
      listed.envelope.result as {
        readonly items: ReadonlyArray<{ readonly name: string }>;
      }
    ).items.map((item) => item.name);
    expect(names).not.toContain(name);
  });
});
