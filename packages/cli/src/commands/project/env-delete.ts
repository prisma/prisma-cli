/** The `project env delete` command. */

import {
  type Block,
  defineCommand,
  noDataLines,
  type Presentations,
  positional,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import { listScopeCommand } from "../../controllers/app-env";
import {
  apiCallError,
  findVariableByNaturalKey,
} from "../../controllers/app-env-api";
import { formatScopeLabel } from "../../lib/app/env-config";
import { runCommand, userChoice } from "../../lib/app/env-errors";
import { scopeLabel, serializeEnvDelete } from "../../presenters/app-env";
import { outputSchemaFor } from "../../result-schemas";
import type { EnvRmResult } from "../../types/app-env";
import { projectRef } from "../../types/project";
import {
  branchFlag,
  envDeprecationDiagnostic,
  projectFlag,
  requireEnvScope,
  resolveEnvTarget,
  roleFlag,
} from "./env-shared";

const TITLE = "Deleting the environment variable from the scope.";

function deletePresentations(result: EnvRmResult): Presentations {
  return {
    stdout: noDataLines("A delete has no data; its exit code is the result."),
    json: () => serializeEnvDelete(result),
    next: () => [],
    human: (): Block[] => [
      { kind: "summary", status: "info", text: TITLE },
      {
        kind: "fields",
        rows: [
          { label: "project", value: result.project.name },
          { label: "scope", value: scopeLabel(result.variable.scope) },
          { label: "key", value: result.variable.key },
        ],
      },
    ],
  };
}

export const projectEnvDeleteCommand = defineCommand({
  maturity: "preview",
  outputSchema: outputSchemaFor("project env delete"),
  args: {
    positionals: {
      key: positional.string({
        brief: "Variable key to delete",
        placeholder: "key",
      }),
    },
    flags: {
      role: roleFlag,
      branch: branchFlag,
      project: projectFlag,
    },
  },
  help: {
    summary:
      "Delete an environment variable from one scope: production, preview, or one branch",
    description:
      "Removes the variable from the named scope only; the same key in other scopes is untouched. Deploy to remove the value from running services. If your app defines its services in code, for example in a module.ts, a service that the code doesn't pass the variable to can keep the value after that deploy, even if it never reads it. To stop a leaked key from working, revoke it at its provider. If the deletion leaves a service without a variable it requires, the deploy stops, and the running services keep the value. The key is the consent token; pass it with --confirm to run non-interactively.",
    examples: [
      "project env delete STRIPE_KEY --role production --confirm STRIPE_KEY",
      "project env delete STRIPE_KEY --role preview --confirm STRIPE_KEY",
      "project env delete DATABASE_URL --branch feature/foo --confirm DATABASE_URL",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const key = args.positionals.key;
    const scope = requireEnvScope(args.flags, "delete");
    const { projectId, verboseContext, resolved } = await resolveEnvTarget(
      ctx,
      args.flags,
      scope,
      "project env delete",
      false,
    );

    const existing = await findVariableByNaturalKey(
      ctx.api,
      projectId,
      key,
      resolved,
      ctx.signal,
    );
    if (!existing) {
      throw new CliStructuredError(
        "PROJECT.ENV_VARIABLE_NOT_FOUND",
        `Variable "${key}" not found in ${formatScopeLabel(scope)}`,
        {
          why: "No variable with this key exists in the targeted scope, so there is nothing to delete.",
          nextActions: [
            userChoice(
              "List the variables in the same scope with the command below.",
            ),
            runCommand(
              listScopeCommand(
                scope,
                resolved.variableGroup,
                args.flags.project,
              ),
            ),
          ],
        },
      );
    }

    await ctx.prompt.consent(
      `Deleting ${key} from ${formatScopeLabel(scope)} removes its value there for good.`,
      { token: key },
    );

    const { error, response } = await ctx.api.DELETE(
      "/v1/environment-variables/{envVarId}",
      {
        params: { path: { envVarId: existing.id } },
        signal: ctx.signal,
      },
    );
    if (error) {
      throw apiCallError(`Failed to delete ${key}`, response, error);
    }

    const result: EnvRmResult = {
      project: projectRef(verboseContext.project),
      variable: { id: existing.id, key, scope: resolved.descriptor },
    };
    return ok(
      ctx.present(
        {
          data: result,
          diagnostics: [
            envDeprecationDiagnostic(
              "delete",
              scope,
              args.flags.project,
              resolved.variableGroup,
            ),
          ],
        },
        deletePresentations(result),
      ),
    );
  },
});
