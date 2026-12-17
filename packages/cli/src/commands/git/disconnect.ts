/** The `git disconnect` command. */

import {
  type Block,
  defineCommand,
  noDataLines,
  type Presentations,
} from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import {
  readFirstSourceRepository,
  repoConnectionApiError,
  repoNotConnectedError,
  toRepositoryConnection,
} from "../../controllers/project";
import { outputSchemaFor } from "../../result-schemas";
import type { ProjectRepositoryConnectionResult } from "../../types/project";
import { projectFlag, resolveGitContext } from "./context";

function disconnectPresentations(
  result: ProjectRepositoryConnectionResult,
): Presentations {
  return {
    stdout: noDataLines(
      "Disconnecting a repository has no data; its exit code is the result.",
    ),
    json: () => result,
    next: () => [],
    human: (): Block[] => [
      {
        kind: "summary",
        status: "ok",
        text: "Disconnecting Git from the resolved project.",
      },
      {
        kind: "fields",
        rows: [
          { label: "project", value: result.project.name },
          { label: "workspace", value: result.workspace.name },
          {
            label: "repository",
            value: result.repositoryConnection.repository.fullName,
          },
        ],
      },
      {
        kind: "list",
        items: [
          "GitHub branch automation is no longer active for this project.",
        ],
      },
    ],
  };
}

export const gitDisconnectCommand = defineCommand({
  maturity: "preview",
  outputSchema: outputSchemaFor("git disconnect"),
  args: { flags: { project: projectFlag } },
  help: {
    summary: "Disconnect the GitHub repository: pushes stop deploying",
    description:
      "Stops deploy-on-push by removing the repository connection. Nothing already deployed changes: existing branches, services, and databases stay as they are.",
    examples: ["git disconnect", "git disconnect --project proj_123"],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const { api, target } = await resolveGitContext(
      ctx,
      args.flags.project,
      "git disconnect",
    );
    const existing = await readFirstSourceRepository(
      api,
      target.project.id,
      ctx.signal,
    );
    if (!existing) {
      throw repoNotConnectedError();
    }

    const { error, response } = await api.DELETE(
      "/v1/source-repositories/{id}",
      { params: { path: { id: existing.id } }, signal: ctx.signal },
    );
    if (error) {
      throw repoConnectionApiError(
        "Failed to disconnect GitHub repository",
        response,
        error,
      );
    }

    const result: ProjectRepositoryConnectionResult = {
      ...target,
      repositoryConnection: toRepositoryConnection(existing),
    };
    return ok(ctx.present({ data: result }, disconnectPresentations(result)));
  },
});
