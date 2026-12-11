/** The `project variable group update` command. */
import {
  type Block,
  defineCommand,
  flag,
  type Presentations,
  positional,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import {
  formatGroupRule,
  isBuiltInGroup,
  listVariableGroups,
  updateVariableGroup,
  variableErrorToStructured,
} from "../../../lib/variable/api";
import { resolveActiveWorkspace } from "../../resources-shared/workspace";
import { resolvePinnedProject } from "../context";
import { projectFlag } from "./shared";

const GROUP_NAME_RE = /^[a-z0-9]+([/-][a-z0-9]+)*$/;

function updatePresentations(result: {
  projectId: string;
  group: {
    id: string;
    name: string;
    class: string;
    rule: string | null;
    ruleValue: string | null;
    displayRule: string;
  };
}): Presentations {
  return {
    stdout: () => [result.group.id],
    json: () => ({
      projectId: result.projectId,
      group: {
        id: result.group.id,
        name: result.group.name,
        class: result.group.class,
        rule: result.group.rule,
        ruleValue: result.group.ruleValue,
      },
    }),
    next: () => [],
    human: (): Block[] => [
      {
        kind: "summary",
        status: "info",
        text: "Variable group updated.",
      },
      {
        kind: "fields",
        rows: [
          { label: "project", value: result.projectId },
          { label: "name", value: result.group.name },
          { label: "type", value: result.group.class },
          { label: "rule", value: result.group.displayRule },
          { label: "id", value: result.group.id },
        ],
      },
    ],
  };
}

export const projectVariableGroupUpdateCommand = defineCommand({
  args: {
    positionals: {
      currentName: positional.string({
        brief: "Current group name",
        placeholder: "current-name",
      }),
    },
    flags: {
      name: flag.string({
        brief: "New name for the group",
        placeholder: "new-name",
      }),
      equals: flag.string({
        brief: "New equals rule; cannot be combined with --starts-with",
        placeholder: "branch-name",
      }),
      startsWith: flag.string({
        brief: "New startsWith rule; cannot be combined with --equals",
        placeholder: "prefix",
      }),
      project: projectFlag,
    },
  },
  help: {
    summary: "Rename a group or change its rule",
    description:
      "Updates a variable group: rename it with --name, replace its rule with --equals or --starts-with, or do both at once. The built-in groups, production and preview, cannot be changed.",
    examples: [
      "project variable group update staging --name staging/eu",
      "project variable group update staging --equals staging-branch",
      "project variable group update features --starts-with feature/",
      "project variable group update staging --name staging/new --equals staging-new",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    if (
      args.flags.equals !== undefined &&
      args.flags.startsWith !== undefined
    ) {
      throw new CliStructuredError(
        "VARIABLE.GROUP_RULE_CONFLICT",
        "project variable group update accepts --equals or --starts-with, not both",
        {
          why: "A group has exactly one rule.",
          nextActions: [
            {
              kind: "user-choice",
              label: "Pass --equals <value> or --starts-with <prefix>.",
            },
          ],
        },
      );
    }

    if (args.flags.name !== undefined && !GROUP_NAME_RE.test(args.flags.name)) {
      throw new CliStructuredError(
        "VARIABLE.GROUP_INVALID_NAME",
        `"${args.flags.name}" is not a valid group name`,
        {
          why: "Group names must be lowercase letters and digits, with single - or / separators between segments.",
          nextActions: [
            {
              kind: "user-choice",
              label: "Examples: staging, feat/eu, preview-v2.",
            },
          ],
        },
      );
    }

    if (
      args.flags.name === undefined &&
      args.flags.equals === undefined &&
      args.flags.startsWith === undefined
    ) {
      throw new CliStructuredError(
        "VARIABLE.GROUP_NOTHING_TO_UPDATE",
        "project variable group update requires at least one of --name, --equals, or --starts-with",
        {
          why: "Nothing to update.",
          nextActions: [
            {
              kind: "user-choice",
              label:
                "Pass --name <new-name> to rename, or --equals/--starts-with to change the rule.",
            },
          ],
        },
      );
    }

    const workspace = await resolveActiveWorkspace(ctx);
    const resolved = await resolvePinnedProject(
      ctx,
      workspace,
      args.flags.project,
      "project variable group update",
    );
    const projectId = resolved.project.id;

    const groupsResult = await listVariableGroups(
      ctx.api,
      projectId,
      ctx.signal,
    );
    if (groupsResult.isErr()) {
      throw variableErrorToStructured(
        "Failed to list variable groups",
        groupsResult.error,
      );
    }
    const existing = groupsResult.value.find(
      (g) => g.name === args.positionals.currentName,
    );

    if (!existing) {
      throw new CliStructuredError(
        "VARIABLE.GROUP_NOT_FOUND",
        `Variable group "${args.positionals.currentName}" not found`,
        {
          why: "No group with this name exists in the project.",
          nextActions: [
            {
              kind: "user-choice",
              label:
                "Run `prisma project variable group list` to see all groups.",
            },
          ],
        },
      );
    }

    if (isBuiltInGroup(existing)) {
      throw new CliStructuredError(
        "VARIABLE.BUILTIN_GROUP_UPDATE",
        `Built-in group "${existing.name}" cannot be changed`,
        {
          why: "Every project has the production and preview groups. They are part of the platform, so they cannot be renamed, given a rule, or deleted.",
          nextActions: [
            {
              kind: "user-choice",
              label:
                "Create a custom group with `prisma project variable group create`, or run `prisma project variable group list` to see the custom groups.",
            },
          ],
        },
      );
    }

    const patch: {
      name?: string;
      rule?: { type: "equals" | "startsWith"; value: string };
    } = {};

    if (args.flags.name !== undefined) {
      patch.name = args.flags.name;
    }

    if (args.flags.equals !== undefined) {
      patch.rule = { type: "equals", value: args.flags.equals };
    } else if (args.flags.startsWith !== undefined) {
      patch.rule = { type: "startsWith", value: args.flags.startsWith };
    }

    const updateResult = await updateVariableGroup(
      ctx.api,
      existing.id,
      patch,
      ctx.signal,
    );
    if (updateResult.isErr()) {
      throw variableErrorToStructured(
        "Failed to update variable group",
        updateResult.error,
      );
    }
    const updated = updateResult.value;

    const data = {
      projectId,
      group: {
        id: updated.id,
        name: updated.name,
        class: updated.class,
        rule: updated.rule,
        ruleValue: updated.ruleValue,
        displayRule: formatGroupRule(updated),
      },
    };

    return ok(ctx.present({ data }, updatePresentations(data)));
  },
});
