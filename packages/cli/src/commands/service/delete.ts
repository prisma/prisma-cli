import { defineCommand, flag } from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import type { RemovedAppRecord } from "../../lib/app/app-provider";
import { outputSchemaFor } from "../../result-schemas";
import { projectRef } from "../../types/project";
import { deleteFailedError, userCancelledError } from "./errors";
import { deletePresentations } from "./presentation";
import { destroyProgressReporter } from "./release";
import type { ServiceDeleteResult } from "./results";
import {
  describeServiceLocation,
  resolveServiceReadState,
  serviceBranch,
  servicePositional,
  toServiceSummary,
} from "./target";

export const serviceDeleteCommand = defineCommand({
  maturity: "preview",
  outputSchema: outputSchemaFor("service delete"),
  help: {
    summary: "Delete a service from one branch",
    description:
      "Removes the service from the targeted Branch only: its versions stop serving and its URL goes away. The same service on other branches is untouched. The confirmation token is the service name, or the address when you pass one; pass it with --confirm to run non-interactively.",
    examples: [
      "service delete my-service",
      "service delete my-service --confirm my-service",
      "service delete @pr-42:shop.api --confirm @pr-42:shop.api",
    ],
  },
  args: {
    flags: {
      project: flag.string({
        brief: "Project id or name",
        placeholder: "id-or-name",
      }),
      branch: flag.string({
        brief:
          "Branch to delete the service from (default: the default branch)",
        placeholder: "name",
      }),
    },
    positionals: {
      service: servicePositional,
    },
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const state = await resolveServiceReadState(ctx, {
      serviceName: args.positionals.service,
      projectRef: args.flags.project,
      branchName: args.flags.branch,
      commandName: "service delete",
    });

    const granted = await ctx.prompt.consent(
      `Delete Service "${state.service.name}" (${state.service.id}) ${describeServiceLocation(state)} and every version it owns?`,
      { token: state.address?.text ?? state.service.name },
    );
    // A token consent resolves to true or throws (mismatch, or the
    // engine's consent-required error), so this guard only fires if that
    // contract ever loosens — never proceed with a destructive call on a
    // falsy consent.
    if (!granted) {
      throw userCancelledError("Service deletion canceled");
    }

    ctx.report({ kind: "step-started", step: "delete" });
    ctx.report({
      kind: "status",
      subject: state.service.name,
      status: "deleting",
    });
    let deletedService: RemovedAppRecord;
    try {
      deletedService = await state.provider.removeApp(state.service.id, {
        signal: ctx.signal,
        progress: destroyProgressReporter(ctx, state.service.name),
      });
    } catch (error) {
      ctx.report({ kind: "step-finished", step: "delete", outcome: "failed" });
      throw deleteFailedError(
        "Failed to delete service",
        error,
        state.service.name,
      );
    }
    ctx.report({ kind: "step-finished", step: "delete", outcome: "ok" });

    const result: ServiceDeleteResult = {
      project: projectRef(state.target.project),
      branch: serviceBranch(state.target.branch),
      service: toServiceSummary(deletedService),
      deleted: true,
      versionsDeleted: deletedService.versionsDeleted,
    };
    return ok(ctx.present({ data: result }, deletePresentations(result)));
  },
});
