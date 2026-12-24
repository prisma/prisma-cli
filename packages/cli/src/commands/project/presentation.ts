/** Presentation helpers shared by the `project *` commands. */
import type { Presentations } from "@prisma/cli-engine";
import type { Diagnostic, NextAction } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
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

function createdRegionText(region: string | undefined): string {
  return region === undefined
    ? `The Project has no region. Deploys that name none create its services and databases in us-east-1, and those can't move later. To use another region, create a Project with ${CLI_NAME} project create <name> --region <region>.`
    : `Region: ${region}. It can't be changed later.`;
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
            {
              kind: "summary" as const,
              status: "info" as const,
              text: createdRegionText(result.project.defaultRegion),
            },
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
