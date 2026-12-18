/** Flags, scope resolution and presentation shared by the
 *  `project env *` commands. */
import { type Block, flag, type Presentations } from "@prisma/cli-engine";
import type { Diagnostic } from "@prisma/cli-engine/protocol";
import {
  formatCommandArgument,
  projectArgument,
} from "../../command-arguments";
import { resolveScopeToApi } from "../../controllers/app-env";
import type { ResolvedEnvFileScope } from "../../controllers/app-env-file";
import { type EnvScope, resolveEnvScope } from "../../lib/app/env-config";
import {
  envUsageError,
  runCommand,
  userChoice,
} from "../../lib/app/env-errors";
import { scopeLabel, serializeEnvWrite } from "../../presenters/app-env";
import type {
  EnvAddResult,
  EnvResolvedContext,
  EnvScopeDescriptor,
  EnvUpdateResult,
  EnvVariableMetadata,
} from "../../types/app-env";
import { resolveActiveWorkspace } from "../resources-shared/workspace";
import { type ProjectCommandContext, resolvePinnedProject } from "./context";
import { isValidRuleValue } from "./variable/shared";

export const roleFlag = flag.enum({
  brief:
    "Project-wide scope: production, or preview (shared by every preview branch)",
  values: ["production", "preview"],
});

export const projectFlag = flag.string({
  brief:
    "Project id or name (default: the project this directory is linked to)",
  placeholder: "id-or-name",
});

export const branchFlag = flag.string({
  brief:
    "Scope to one preview branch's override; use for values only that branch needs",
  placeholder: "git-name",
});

export const fileFlag = flag.string({
  brief:
    "Read KEY=VALUE assignments from a dotenv file; use to import many variables at once",
  placeholder: "path",
});

export interface EnvScopeFlags {
  readonly role?: string;
  readonly branch?: string;
  readonly project?: string;
}

export function requireEnvScope(
  flags: EnvScopeFlags,
  command: "add" | "update" | "delete",
): EnvScope {
  const scope = resolveEnvScope(
    { roleName: flags.role, branchName: flags.branch },
    { requireExplicit: true, command },
  );
  if (!scope) {
    throw envUsageError(
      "PROJECT.ENV_SCOPE_REQUIRED",
      `prisma project env ${command} requires --role or --branch`,
      "Writing without an explicit scope is rejected.",
      "Pass --role production, --role preview, or --branch <git-name>.",
      [`prisma project env ${command} KEY=value --role production`],
    );
  }
  return scope;
}

export interface EnvTarget {
  readonly projectId: string;
  readonly verboseContext: EnvResolvedContext;
  readonly resolved: ResolvedEnvFileScope;
}

/** Workspace, pinned project and the API scope every env write needs. */
export async function resolveEnvTarget(
  ctx: ProjectCommandContext,
  flags: EnvScopeFlags,
  scope: EnvScope,
  commandName: string,
  createBranchIfMissing: boolean,
): Promise<EnvTarget> {
  const workspace = await resolveActiveWorkspace(ctx);
  const target = await resolvePinnedProject(
    ctx,
    workspace,
    flags.project,
    commandName,
  );
  const resolved = await resolveScopeToApi(ctx.api, target.project.id, scope, {
    createBranchIfMissing,
    signal: ctx.signal,
  });

  return {
    projectId: target.project.id,
    verboseContext: {
      workspace,
      project: target.project,
      resolution: target.resolution,
    },
    resolved,
  };
}

/** The human table's rows: the first cell glues the key to where the
 *  value comes from, which is what a reader wants to see. */
export function variableRows(
  variables: readonly EnvVariableMetadata[],
): string[][] {
  return variables.map((variable) => [
    `${variable.key} (${variable.source})`,
    variable.id,
    variable.isManagedBySystem ? "default" : "",
  ]);
}

/** The stdout lane's rows: the bare key, because a consumer piping this
 *  should not have to split on `" ("` to recover it (conventions §8 —
 *  the stdout lane carries data, not decoration). The source is in the
 *  `--json` record. */
export function variableStdoutRows(
  variables: readonly EnvVariableMetadata[],
): string[][] {
  return variables.map((variable) => [
    variable.key,
    variable.id,
    variable.isManagedBySystem ? "default" : "",
  ]);
}

export function variableFieldRows(
  projectName: string,
  scope: EnvScopeDescriptor,
  variable: EnvVariableMetadata,
) {
  return [
    { label: "project", value: projectName },
    { label: "scope", value: scopeLabel(scope) },
    { label: "key", value: variable.key },
    { label: "id", value: variable.id },
    { label: "last updated", value: variable.updatedAt },
  ];
}

export function fileWritePresentations(
  input: {
    readonly title: string;
    readonly emptyMessage: string;
    readonly scope: EnvScopeDescriptor;
    readonly filePath: string;
    readonly variables: readonly EnvVariableMetadata[];
  },
  result: EnvAddResult | EnvUpdateResult,
): Presentations {
  const rows = variableRows(input.variables);
  return {
    stdout: () => variableStdoutRows(input.variables),
    json: () => serializeEnvWrite(result),
    next: () => [],
    human: (): Block[] => [
      { kind: "summary", status: "info", text: input.title },
      {
        kind: "fields",
        rows: [
          {
            label: "target",
            value: `${scopeLabel(input.scope)} from ${input.filePath}`,
          },
        ],
      },
      ...(rows.length === 0
        ? [{ kind: "list" as const, items: [input.emptyMessage] }]
        : [
            {
              kind: "table" as const,
              columns: ["variable", "id", "status"],
              rows,
            },
          ]),
    ],
  };
}

/** The legacy "the key has no preview default" warnings, which the engine
 *  envelope carries as warn diagnostics. */
export function previewDefaultDiagnostics(
  warnings: readonly string[],
): Diagnostic[] {
  return warnings.map((warning) => ({
    code: "PROJECT.ENV_PREVIEW_DEFAULT_MISSING" as const,
    severity: "warn" as const,
    summary: warning,
    nextActions: [],
  }));
}

/** The warn diagnostic every `prisma project env` run carries, because
 *  these commands will soon be deprecated. A write with a `--branch` scope
 *  changes a branch override, which `prisma project variable` cannot write,
 *  so that warning points to branch variables and service variables instead.
 *  The suggested commands repeat the run's `--project` and quote every
 *  value for the shell. An override's replacements need values only the
 *  user has, so they are named in text, not as commands to run. A branch
 *  that receives a custom group is pointed to that group; any other branch
 *  is offered a group of its own when a group rule can hold its name. A
 *  group that already exists may hold the key, which `add` refuses, so
 *  the actions offer `update` too. */
export function envDeprecationDiagnostic(
  command: "add" | "update" | "delete" | "list",
  scope: EnvScope | null,
  project: string | undefined,
  branchGroup?: { readonly name: string; readonly class: string },
): Diagnostic {
  const projectArg = projectArgument(project);

  if (scope?.kind === "branch" && command !== "list") {
    const branch = formatCommandArgument(scope.branchName);
    const branchList = `prisma project variable list --branch ${branch}${projectArg}`;
    const addVariable = `prisma project variable add KEY=<value> --group <group-name>${projectArg}`;
    const existingGroupActions = (group: string) => [
      userChoice(
        `Add a key the group does not have: \`prisma project variable add KEY=<value> --group ${group}${projectArg}\`.`,
      ),
      userChoice(
        `Change a key the group has: \`prisma project variable update KEY=<value> --group ${group}${projectArg}\`. This changes the value for every branch that receives the group.`,
      ),
    ];
    let groupActions: Diagnostic["nextActions"];
    if (branchGroup?.class === "custom") {
      const group = formatCommandArgument(branchGroup.name);
      groupActions = [
        userChoice(
          `This branch receives the custom group \`${branchGroup.name}\`, so a key in that group reaches every branch that receives it. List the group's keys first: \`prisma project variable list --group ${group}${projectArg}\`.`,
        ),
        ...existingGroupActions(group),
      ];
    } else if (isValidRuleValue(scope.branchName)) {
      groupActions = [
        userChoice(
          `Give this branch its own variable group. First list the keys it receives now: \`${branchList}\`. Then create the group: \`prisma project variable group create <group-name> --equals ${branch}${projectArg}\`. From then on the branch receives only that group's variables, so add every key it needs before its next deploy. Values are never shown, so take each value from where you keep it.`,
        ),
        userChoice(`Add a branch variable to the group: \`${addVariable}\`.`),
      ];
    } else {
      const received =
        branchGroup === undefined
          ? "the group it receives"
          : `the group it receives, \`${branchGroup.name}\``;
      groupActions = [
        userChoice(
          `A group rule cannot name this branch: its name has characters a rule does not allow. To give it a branch variable, use ${received}, so the key also reaches every other branch that receives that group. \`${branchList}\` shows the group and the keys the branch receives.`,
        ),
        ...existingGroupActions(
          branchGroup === undefined
            ? "<group-name>"
            : formatCommandArgument(branchGroup.name),
        ),
      ];
    }
    return {
      code: "PROJECT.ENV_OVERRIDE_SOON_DEPRECATED",
      severity: "warn",
      summary:
        "Branch overrides and `prisma project env` will soon be deprecated. Use a branch variable or a service variable instead.",
      why: "A branch variable is stored in a variable group, and every branch that receives the group gets it. A service variable is stored on one service, and wins over branch variables for that service only.",
      nextActions: [
        ...groupActions,
        userChoice(
          "For a value that only one service reads, set a service variable on the service's Variables page in Console.",
        ),
      ],
    };
  }

  let replacement = `prisma project variable ${command}`;
  if (scope?.kind === "role") {
    replacement += ` --group ${scope.role}`;
  } else if (scope?.kind === "branch") {
    replacement += ` --branch ${formatCommandArgument(scope.branchName)}`;
  }
  replacement += projectArg;

  return {
    code: "PROJECT.ENV_SOON_DEPRECATED",
    severity: "warn",
    summary: `\`prisma project env\` will soon be deprecated. Use \`${replacement}\` instead.`,
    nextActions: [runCommand(`prisma project variable ${command} --help`)],
  };
}
