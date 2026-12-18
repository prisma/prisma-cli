import { CliStructuredError } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import {
  type ApiErrorBody,
  apiErrorDetail,
  apiFailure,
} from "../../lib/management-api-error";

/** The API's message is the `why`, even on a 5xx answer: for a build log
 *  it says what to do, such as how long GitHub's rate limit lasts (HTTP
 *  503). Its hint is not used, because it names API routes, not commands. */
export function buildApiError(
  summary: string,
  response: Response | undefined,
  error: ApiErrorBody | undefined,
): CliStructuredError {
  const status = response?.status ?? 0;
  const detail = apiErrorDetail(error);
  const failure = apiFailure(status, detail);
  return new CliStructuredError("BUILD.API_ERROR", summary, {
    why: detail.message ?? failure.why,
    ...(failure.meta === undefined ? {} : { meta: failure.meta }),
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
