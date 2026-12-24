import { CliStructuredError } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import {
  type ApiErrorBody,
  apiErrorDetail,
  apiFailure,
} from "../../lib/management-api-error";
import {
  atFailingStep,
  type BuildFailure,
  buildAgainActions,
  failureReason,
  NO_RECORDED_REASON,
} from "./failure";

/** The API's hint is not used, because it names API routes, not
 *  commands. */
export function buildApiError(
  summary: string,
  response: Response | undefined,
  error: ApiErrorBody | undefined,
): CliStructuredError {
  return apiError(summary, response, error, false);
}

/**
 * A failed read of a build's log. The API documents its 503 as "The CI
 * provider is limiting requests, or did not answer. The message says when
 * to retry", a message written for the caller, so it is relayed as given.
 * With `failed`, the build's own record, the error also says why that build
 * failed.
 */
export function buildLogsApiError(
  summary: string,
  response: Response | undefined,
  error: ApiErrorBody | undefined,
  failed?: BuildFailure,
): CliStructuredError {
  const unreadable = apiError(
    summary,
    response,
    error,
    response?.status === 503,
  );
  if (failed === undefined) {
    return unreadable;
  }
  const reason = failureReason(failed);
  const buildAgain = buildAgainActions(failed);
  const failure = `The build failed${atFailingStep(failed)}`;
  return new CliStructuredError(unreadable.code, summary, {
    why: `${unreadable.why}\n${
      reason === undefined
        ? `${failure}. ${NO_RECORDED_REASON}`
        : `${failure}, for this reason:\n${reason}`
    }`,
    ...(unreadable.meta === undefined ? {} : { meta: unreadable.meta }),
    nextActions:
      reason === undefined && buildAgain.length === 0
        ? unreadable.nextActions
        : buildAgain,
  });
}

function apiError(
  summary: string,
  response: Response | undefined,
  error: ApiErrorBody | undefined,
  relayed: boolean,
): CliStructuredError {
  const status = response?.status ?? 0;
  const detail = apiErrorDetail(error);
  const failure = apiFailure(status, detail);
  return new CliStructuredError("BUILD.API_ERROR", summary, {
    why: relayed ? (detail.message ?? failure.why) : failure.why,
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
