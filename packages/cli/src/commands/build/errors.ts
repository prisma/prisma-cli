import { CliStructuredError } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import {
  type ApiErrorBody,
  apiErrorDetail,
} from "../../lib/management-api-error";

/** The API's message is the `why`: for a build log it already says what
 *  to do. Its hint is not used, because it names API routes, not commands. */
export function buildApiError(
  summary: string,
  response: Response | undefined,
  error: ApiErrorBody | undefined,
): CliStructuredError {
  const status = response?.status ?? 0;
  const detail = apiErrorDetail(error);
  return new CliStructuredError("BUILD.API_ERROR", summary, {
    why:
      detail.message ??
      `The Management API returned status ${status || "unknown"}.`,
    ...(status || detail.code !== undefined
      ? {
          meta: {
            ...(status ? { status } : {}),
            ...(detail.code !== undefined ? { apiCode: detail.code } : {}),
          },
        }
      : {}),
    nextActions: [
      status === 404
        ? {
            kind: "run-command",
            label: "List the project's builds",
            command: `${CLI_NAME} build list`,
          }
        : {
            kind: "user-choice",
            label:
              "Re-run with --log-level verbose for the underlying API response details.",
          },
    ],
  });
}
