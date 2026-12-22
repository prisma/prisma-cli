/** The `git connect` command. */

import {
  type Block,
  defineCommand,
  noDataLines,
  type Presentations,
  positional,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import type { ManagementApiClient } from "@prisma/management-api-sdk";
import type { GitHubRepositoryReference } from "../../adapters/git";
import {
  parseGitHubRepositoryUrl,
  readGitOriginRemote,
} from "../../adapters/git";
import { CLI_NAME } from "../../cli-name";
import {
  createGitHubInstallIntent,
  findRepositoryInInstallations,
  GITHUB_INSTALL_POLL_INTERVAL_MS,
  GITHUB_INSTALL_POLL_TIMEOUT_MS,
  type InstalledRepositoryMatch,
  listScmInstallations,
  readFirstSourceRepository,
  readPositiveIntegerEnv,
  repoAlreadyConnectedError,
  repoConnectionApiError,
  repositoryFullNamesMatch,
  toRepositoryConnection,
  unsupportedRepositoryProviderError,
} from "../../controllers/project";
import { formatGitConnectionDetail } from "../../presenters/project";
import { outputSchemaFor } from "../../result-schemas";
import type { ProjectRepositoryConnectionResult } from "../../types/project";
import {
  type GitCommandContext,
  projectFlag,
  resolveGitContext,
} from "./context";
import { installWaitFailedError } from "./errors";

/** Where the deploy workflow's inputs and the minimal file are documented. */
const WORKFLOW_DOCS_URL =
  "https://github.com/prisma/cloud-deploy-action#readme";

const PRISMA_BUILDS_DETAIL =
  "Prisma Builds builds and deploys every push: the default branch to production, every other branch to a preview. The repository needs no workflow.";
const PRISMA_BUILDS_NEXT_STEP =
  "Push a commit to deploy it. If the repository has a workflow running prisma/cloud-deploy-action, remove it, or each push deploys twice.";

/** A connection built by GitHub Actions deploys only from the repository's
 *  own workflow, so a connection without one deploys nothing. */
const WORKFLOW_DETAIL =
  "Deploys run from the repository's GitHub Actions workflow (prisma/cloud-deploy-action), which must exist on each pushed branch; the platform does not build on push.";
const WORKFLOW_NEXT_STEP =
  "If the repository has no .github/workflows/prisma-deploy.yml yet, add one running prisma/cloud-deploy-action@v1 with `id-token: write`; a push of any branch that lacks the file deploys nothing.";

/** The legacy wait line, printed once before the poll loop. */
const WAIT_MESSAGE =
  "Waiting for GitHub App installation or repository access approval...";

/**
 * The legacy `resolveInstalledRepository`: find the repository in the
 * workspace's GitHub App installations, and when it is not there yet,
 * send the user to an install intent and wait for them to finish. The
 * engine owns the announcement, the browser and the polling clock; this
 * only supplies the address, the cadence and the question being polled.
 */
async function resolveInstalledRepository(
  ctx: GitCommandContext,
  api: ManagementApiClient,
  workspaceId: string,
  repository: GitHubRepositoryReference,
): Promise<InstalledRepositoryMatch> {
  const inspect = async (signal: AbortSignal) =>
    findRepositoryInInstallations(
      api,
      await listScmInstallations(api, workspaceId, signal),
      repository,
      signal,
    );

  const first = await inspect(ctx.signal);
  if (first.match) {
    return first.match;
  }

  const installUrl = await createGitHubInstallIntent(
    api,
    workspaceId,
    ctx.signal,
  );

  let match: InstalledRepositoryMatch | null = null;
  let inspectableInstallationCount = 0;

  try {
    await ctx.prompt.browserWait({
      url: installUrl,
      message: WAIT_MESSAGE,
      timeout: readPositiveIntegerEnv(
        ctx.env.PRISMA_CLI_GITHUB_INSTALL_TIMEOUT_MS,
        GITHUB_INSTALL_POLL_TIMEOUT_MS,
      ),
      interval: readPositiveIntegerEnv(
        ctx.env.PRISMA_CLI_GITHUB_INSTALL_POLL_INTERVAL_MS,
        GITHUB_INSTALL_POLL_INTERVAL_MS,
      ),
      poll: async (signal) => {
        const lookup = await inspect(signal);
        match = lookup.match;
        inspectableInstallationCount = lookup.inspectableInstallationCount;
        return lookup.match !== null;
      },
    });
  } catch (error) {
    if (
      CliStructuredError.is(error) &&
      error.code === "CLI.BROWSER_WAIT_TIMEOUT"
    ) {
      throw installWaitFailedError(
        repository,
        installUrl,
        inspectableInstallationCount,
      );
    }
    throw error;
  }

  if (match === null) {
    throw installWaitFailedError(
      repository,
      installUrl,
      inspectableInstallationCount,
    );
  }
  return match;
}

/** The connect result in every mode: the connection card, plus what
 *  deploys a push: Prisma Builds, or the workflow you add. */
function connectPresentations(
  result: ProjectRepositoryConnectionResult,
): Presentations {
  const connection = result.repositoryConnection;
  const prismaBuilds = connection.builder === "prisma";
  return {
    stdout: noDataLines(
      "Connecting a repository has no data to pass on; the repository is the one the user named.",
    ),
    json: () => result,
    next: () =>
      prismaBuilds
        ? [{ kind: "user-choice", label: PRISMA_BUILDS_NEXT_STEP }]
        : [
            {
              kind: "edit-file",
              label: WORKFLOW_NEXT_STEP,
            },
            {
              kind: "open-url",
              label: "Workflow reference (prisma/cloud-deploy-action)",
              url: WORKFLOW_DOCS_URL,
            },
          ],
    human: (): Block[] => [
      {
        kind: "summary",
        status: "ok",
        text: "Connecting Git to the resolved project.",
      },
      {
        kind: "fields",
        rows: [
          { label: "project", value: result.project.name },
          { label: "workspace", value: result.workspace.name },
          { label: "repository", value: connection.repository.fullName },
          { label: "status", value: connection.status },
        ],
      },
      {
        kind: "list",
        items: [
          formatGitConnectionDetail(connection.status),
          prismaBuilds ? PRISMA_BUILDS_DETAIL : WORKFLOW_DETAIL,
        ],
      },
    ],
  };
}

export const gitConnectCommand = defineCommand({
  maturity: "preview",
  outputSchema: outputSchemaFor("git connect"),
  // The person installs the GitHub App at a URL while the command
  // waits; a script without a browser must be able to read it from the
  // stream.
  streams: true,
  promisedEvents: ["endpoint"],
  args: {
    positionals: {
      gitUrl: positional.optionalString({
        brief: "GitHub repository URL (default: this repository's origin)",
        placeholder: "git-url",
      }),
    },
    flags: { project: projectFlag },
  },
  help: {
    summary: "Connect a project to a GitHub repository so every push deploys",
    description:
      "Links the repository to the project. Once connected, Prisma Builds builds and deploys every pushed branch to a matching Platform Branch, an isolated environment with its own services, databases, and buckets; the repository needs no workflow. A repository connected before Prisma Builds keeps deploying through its prisma/cloud-deploy-action workflow, and the command then says how to add one. If the Prisma GitHub App does not cover the repository yet, the command opens the install page and waits. Run without a URL to use this repository's origin remote.",
    examples: [
      "git connect",
      "git connect git@github.com:prisma/prisma-cli.git",
      "git connect --project proj_123",
    ],
  },
  // Deliberately no `interaction` need. Only the install wait requires a
  // person, and `prompt.browserWait` refuses a non-interactive session
  // itself, naming the URL. Declaring the need here would have failed
  // every scripted run up front, including the ones that never reach the
  // wait: the repository already connected, or the app already installed.
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const { api, target } = await resolveGitContext(
      ctx,
      args.flags.project,
      "git connect",
    );

    const remoteUrl =
      args.positionals.gitUrl ??
      (await readGitOriginRemote(ctx.cwd, ctx.signal));
    if (!remoteUrl) {
      const example = `${CLI_NAME} git connect git@github.com:prisma/prisma-cli.git`;
      throw new CliStructuredError(
        "GIT.REPO_URL_REQUIRED",
        "Repository connection requires a GitHub repository URL",
        {
          why: "No git-url was provided and the local repo does not have an origin remote.",
          nextActions: [
            {
              kind: "user-choice",
              label: `Pass a GitHub repository URL, or add a GitHub origin remote and rerun ${CLI_NAME} git connect.`,
            },
            { kind: "run-command", label: example, command: example },
          ],
        },
      );
    }

    const repository = parseGitHubRepositoryUrl(remoteUrl);
    if (!repository) {
      throw unsupportedRepositoryProviderError();
    }

    const existing = await readFirstSourceRepository(
      api,
      target.project.id,
      ctx.signal,
    );
    if (existing) {
      const existingConnection = toRepositoryConnection(existing);
      if (
        !repositoryFullNamesMatch(
          existingConnection.repository.fullName,
          repository.fullName,
        )
      ) {
        throw repoAlreadyConnectedError(existingConnection.repository.fullName);
      }

      const idempotent: ProjectRepositoryConnectionResult = {
        ...target,
        repositoryConnection: existingConnection,
      };
      return ok(
        ctx.present({ data: idempotent }, connectPresentations(idempotent)),
      );
    }

    const installed = await resolveInstalledRepository(
      ctx,
      api,
      target.workspace.id,
      repository,
    );

    const { data, error, response } = await api.POST(
      "/v1/source-repositories",
      {
        body: {
          projectId: target.project.id,
          provider: "github",
          providerRepositoryId: installed.repository.id,
          installationId: installed.installation.id,
        },
        signal: ctx.signal,
      },
    );
    if (error || !data) {
      throw repoConnectionApiError(
        "Failed to connect GitHub repository",
        response,
        error,
      );
    }

    const result: ProjectRepositoryConnectionResult = {
      ...target,
      repositoryConnection: toRepositoryConnection(data.data),
    };
    return ok(ctx.present({ data: result }, connectPresentations(result)));
  },
});
