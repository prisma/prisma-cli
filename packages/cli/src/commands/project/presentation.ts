/** Presentation helpers shared by the `project *` commands. */
import type { Presentations } from "@prisma/cli-engine";
import type { Diagnostic, NextAction } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import { DEFAULT_PROJECT_REGION } from "../../lib/project/setup";
import { serializeProjectSetup } from "../../presenters/project";
import type { ProjectSetupResult } from "../../types/project";

/** Deploys come from pushing a connected repository, so the step after
 *  creating or linking a Project is connecting one. */
export const CONNECT_REPO_NEXT_ACTION: NextAction = {
  kind: "run-command",
  label: `${CLI_NAME} git connect`,
  command: `${CLI_NAME} git connect`,
};

/** The legacy local-pin warnings of `project delete` / `project
 *  transfer`: the operation succeeded, so they are warn diagnostics
 *  under the pinned local-state code, never errors. */
export function localPinDiagnostics(warnings: readonly string[]): Diagnostic[] {
  return warnings.map((warning) => ({
    code: "PROJECT.LOCAL_STATE_WRITE_FAILED" as const,
    severity: "warn" as const,
    summary: warning,
    nextActions: [],
  }));
}

function createdRegion(project: ProjectSetupResult["project"]) {
  if (project.defaultRegion === undefined) {
    return [];
  }
  const text =
    project.defaultRegion === DEFAULT_PROJECT_REGION
      ? `Region: ${project.defaultRegion}, the default. It can't be changed later. For another region, create a Project with ${CLI_NAME} project create <name> --region <region>.`
      : `Region: ${project.defaultRegion}. It can't be changed later.`;
  return [{ kind: "summary" as const, status: "info" as const, text }];
}

export function setupPresentations(result: ProjectSetupResult): Presentations {
  return {
    stdout: () => [[result.project.id]],
    human: () => [
      ...(result.action === "created"
        ? [
            {
              kind: "summary" as const,
              status: "ok" as const,
              text: `Created Project "${result.project.name}"`,
            },
            ...createdRegion(result.project),
          ]
        : []),
      {
        kind: "summary",
        status: "ok",
        text: `Linked "${result.directory}" to Project "${result.project.name}"`,
      },
      {
        kind: "summary",
        status: "info",
        text: `Saved ${result.localPin.path}`,
      },
    ],
    json: () => serializeProjectSetup(result),
    next: () => [CONNECT_REPO_NEXT_ACTION],
  };
}
