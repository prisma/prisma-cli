/** The `project variable group create` command. */
import {
  type Block,
  defineCommand,
  flag,
  type Presentations,
  positional,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import {
  createVariableGroup,
  formatGroupRule,
  variableErrorToStructured,
} from "../../../lib/variable/api";
import { resolveActiveWorkspace } from "../../resources-shared/workspace";
import { resolvePinnedProject } from "../context";
import { projectFlag } from "./shared";

const GROUP_NAME_RE = /^[a-z0-9]+([/-][a-z0-9]+)*$/;

function createPresentations(result: {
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
        text: "Variable group created.",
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

export const projectVariableGroupCreateCommand = defineCommand({
  args: {
    positionals: {
      name: positional.string({
        brief:
          "Group name: lowercase letters and digits, with - or / between them",
        placeholder: "name",
      }),
    },
    flags: {
      equals: flag.string({
        brief:
          "Match branches whose git name equals this value exactly. Cannot be used with --starts-with",
        placeholder: "branch-name",
      }),
      startsWith: flag.string({
        brief:
          "Match branches whose git name starts with this prefix. Cannot be used with --equals",
        placeholder: "prefix",
      }),
      project: projectFlag,
    },
  },
  help: {
    summary: "Create a custom variable group with a branch-matching rule",
    description:
      "Creates a new custom group for the project. Supply exactly one of --equals or --starts-with to define which branches receive this group's variables. Branches whose git name equals the value or starts with the prefix will source this group instead of the preview group.",
    examples: [
      "project variable group create staging --equals staging",
      "project variable group create features --starts-with feat/",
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
        "project variable group create accepts --equals or --starts-with, not both",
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

    if (
      args.flags.equals === undefined &&
      args.flags.startsWith === undefined
    ) {
      throw new CliStructuredError(
        "VARIABLE.GROUP_RULE_MISSING",
        "project variable group create requires --equals or --starts-with",
        {
          why: "Every custom group needs a rule so the platform knows which branches to route to it.",
          nextActions: [
            {
              kind: "user-choice",
              label: "Pass --equals <branch-name> or --starts-with <prefix>.",
            },
          ],
        },
      );
    }

    const name = args.positionals.name;
    if (!GROUP_NAME_RE.test(name)) {
      throw new CliStructuredError(
        "VARIABLE.GROUP_INVALID_NAME",
        `"${name}" is not a valid group name`,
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

    const rule =
      args.flags.equals !== undefined
        ? { type: "equals" as const, value: args.flags.equals }
        : { type: "startsWith" as const, value: args.flags.startsWith ?? "" };

    const workspace = await resolveActiveWorkspace(ctx);
    const resolved = await resolvePinnedProject(
      ctx,
      workspace,
      args.flags.project,
      "project variable group create",
    );
    const projectId = resolved.project.id;

    const groupResult = await createVariableGroup(
      ctx.api,
      { projectId, name, rule },
      ctx.signal,
    );
    if (groupResult.isErr()) {
      throw variableErrorToStructured(
        "Failed to create variable group",
        groupResult.error,
      );
    }
    const group = groupResult.value;

    const data = {
      projectId,
      group: {
        id: group.id,
        name: group.name,
        class: group.class,
        rule: group.rule,
        ruleValue: group.ruleValue,
        displayRule: formatGroupRule(group),
      },
    };

    return ok(ctx.present({ data }, createPresentations(data)));
  },
});
