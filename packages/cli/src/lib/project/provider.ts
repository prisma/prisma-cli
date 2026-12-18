import {
  CliStructuredError,
  type NextAction,
} from "@prisma/cli-engine/protocol";
import type { ManagementApiClient } from "@prisma/management-api-sdk";
import { formatPrismaCliCommand } from "../../cli-command";
import type { ProjectSummary } from "../../types/project";
import {
  type ApiErrorBody,
  apiErrorDetail,
  apiFailure,
} from "../management-api-error";

export interface ProjectProvider {
  renameProject(options: {
    projectId: string;
    name: string;
    signal?: AbortSignal;
  }): Promise<ProjectSummary>;
  removeProject(options: {
    projectId: string;
    signal?: AbortSignal;
  }): Promise<void>;
  transferProject(options: {
    projectId: string;
    recipientAccessToken: string;
    signal?: AbortSignal;
  }): Promise<void>;
}

interface RawProjectRecord {
  id: string;
  name: string;
  url?: string | null;
}

export function createManagementProjectProvider(
  client: ManagementApiClient,
): ProjectProvider {
  return {
    async renameProject(options) {
      const result = await client.PATCH("/v1/projects/{id}", {
        params: {
          path: { id: options.projectId },
        },
        body: {
          name: options.name,
        },
        signal: options.signal,
      });
      const status = result.response?.status ?? 0;
      if (status === 400 || status === 422) {
        throw projectRenameFailedError(
          options.name,
          result.response,
          result.error,
        );
      }
      if (result.error || !result.data) {
        throw projectApiError(
          "Failed to rename project",
          result.response,
          result.error,
        );
      }

      const project = result.data.data as RawProjectRecord;
      return {
        id: project.id,
        name: project.name,
        ...(project.url ? { url: project.url } : {}),
      };
    },

    async removeProject(options) {
      const result = await client.DELETE("/v1/projects/{id}", {
        params: {
          path: { id: options.projectId },
        },
        signal: options.signal,
      });
      if (result.response?.status === 400) {
        throw projectDeleteBlockedError(
          options.projectId,
          result.response,
          result.error,
        );
      }
      if (result.error) {
        throw projectApiError(
          "Failed to delete project",
          result.response,
          result.error,
        );
      }
    },

    async transferProject(options) {
      const result = await client.POST("/v1/projects/{id}/transfer", {
        params: {
          path: { id: options.projectId },
        },
        body: {
          recipientAccessToken: options.recipientAccessToken,
        },
        signal: options.signal,
      });
      if (result.response?.status === 400) {
        throw projectTransferRejectedError(
          options.projectId,
          result.response,
          result.error,
        );
      }
      if (result.error) {
        throw projectApiError(
          "Failed to transfer project",
          result.response,
          result.error,
        );
      }
    },
  };
}

function userChoice(label: string): NextAction {
  return { kind: "user-choice", label };
}

export function projectRenameFailedError(
  name: string,
  response: Response | undefined,
  error: ApiErrorBody | undefined,
): CliStructuredError {
  const failure = apiFailure(response?.status ?? 0, apiErrorDetail(error));
  return new CliStructuredError(
    "PROJECT.RENAME_FAILED",
    "Project rename failed",
    {
      why:
        apiErrorDetail(error).message ??
        `The platform rejected the name "${name}".`,
      ...(failure.meta === undefined ? {} : { meta: failure.meta }),
      nextActions: [
        userChoice(
          failure.hint ?? "Pass a different project name and retry the rename.",
        ),
      ],
    },
  );
}

export function projectDeleteBlockedError(
  projectId: string,
  response: Response | undefined,
  error: ApiErrorBody | undefined,
): CliStructuredError {
  const { meta } = apiFailure(response?.status ?? 0, apiErrorDetail(error));
  const deleteServicesCommand = formatPrismaCliCommand([
    "service",
    "delete",
    "--service",
    "<name>",
  ]);
  return new CliStructuredError(
    "PROJECT.DELETE_BLOCKED",
    "Project cannot be deleted yet",
    {
      why:
        apiErrorDetail(error).message ??
        `Project "${projectId}" still has active deployments.`,
      ...(meta === undefined ? {} : { meta }),
      nextActions: [
        userChoice(
          "Delete the project's services first, then retry the deletion.",
        ),
        {
          kind: "run-command",
          label: deleteServicesCommand,
          command: deleteServicesCommand,
        },
      ],
    },
  );
}

export function projectTransferRejectedError(
  projectId: string,
  response: Response | undefined,
  error: ApiErrorBody | undefined,
): CliStructuredError {
  const { meta } = apiFailure(response?.status ?? 0, apiErrorDetail(error));
  return new CliStructuredError(
    "PROJECT.TRANSFER_REJECTED",
    "Project transfer was rejected",
    {
      why:
        apiErrorDetail(error).message ??
        `The platform rejected the transfer of project "${projectId}", for example because the recipient token is invalid or expired.`,
      ...(meta === undefined ? {} : { meta }),
      nextActions: [
        userChoice(
          "Check the recipient workspace session or token and retry the transfer.",
        ),
      ],
    },
  );
}

export function projectApiError(
  summary: string,
  response: Response | undefined,
  error: ApiErrorBody | undefined,
): CliStructuredError {
  const failure = apiFailure(response?.status ?? 0, apiErrorDetail(error));
  return new CliStructuredError("PROJECT.API_ERROR", summary, {
    why: failure.why,
    ...(failure.meta === undefined ? {} : { meta: failure.meta }),
    nextActions: [
      userChoice(
        failure.hint ??
          "Re-run with --log-level verbose for the underlying API response details.",
      ),
    ],
  });
}
