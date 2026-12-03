import { CliStructuredError } from "@prisma/cli-engine/protocol";
import {
  type ApiErrorBody,
  apiErrorDetail,
} from "../../lib/management-api-error";

/** A failed builds request. The API's message is the `why`: for a build
 *  log it already says what to do, such as waiting out a GitHub rate
 *  limit or approving the GitHub App's Actions permission. */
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
      {
        kind: "user-choice",
        label:
          detail.hint ??
          "Re-run with --log-level verbose for the underlying API response details.",
      },
    ],
  });
}
