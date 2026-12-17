import { defineCommand, flag } from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { outputSchemaFor } from "../../result-schemas";
import { projectRef } from "../../types/project";
import { deployFailedError, runCommandAction } from "./errors";
import { showPresentations } from "./presentation";
import type { ServiceShowResult } from "./results";
import {
  applyLiveVersionHint,
  resolveCurrentLiveVersionId,
  resolveServiceReadState,
  servicePositional,
  sortVersionsNewestFirst,
  toServiceSummary,
} from "./target";

export const serviceShowCommand = defineCommand({
  maturity: "preview",
  outputSchema: outputSchemaFor("service show"),
  help: {
    summary: "Show a service and the version currently serving traffic",
    description:
      "Shows the version serving traffic and the service's live URL, when the service has a live version; a service that has never deployed has none yet. Inspect other versions with 'service version list' and 'service version show'.",
    examples: [
      "service show my-service",
      "service show my-service --branch feature-x",
    ],
  },
  args: {
    flags: {
      project: flag.string({
        brief: "Project id or name",
        placeholder: "id-or-name",
      }),
      branch: flag.string({
        brief: "Branch the service lives on (default: the default branch)",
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
      commandName: "service show",
    });

    const deploymentsResult = await state.provider
      .listDeployments(state.service.id, { signal: ctx.signal })
      .catch((error) => {
        throw deployFailedError("Failed to inspect service", error, [
          runCommandAction(
            "List versions",
            `service version list ${state.service.name}`,
          ),
        ]);
      });
    const currentLiveDeploymentId = resolveCurrentLiveVersionId(
      deploymentsResult.app,
      deploymentsResult.deployments,
    );
    const deployments = sortVersionsNewestFirst(
      applyLiveVersionHint(
        deploymentsResult.deployments,
        currentLiveDeploymentId,
      ),
    );
    const liveVersion = currentLiveDeploymentId
      ? (deployments.find(
          (deployment) => deployment.id === currentLiveDeploymentId,
        ) ?? null)
      : null;

    const result: ServiceShowResult = {
      project: projectRef(state.target.project),
      service: toServiceSummary(deploymentsResult.app),
      liveVersion,
      // A service that was never promoted still carries an endpoint
      // domain, and that domain does not resolve. Only a service with a
      // live deployment has a URL to show.
      liveUrl: liveVersion ? deploymentsResult.app.liveUrl : null,
      recentVersions: deployments.slice(0, 5),
    };
    return ok(ctx.present({ data: result }, showPresentations(result)));
  },
});
