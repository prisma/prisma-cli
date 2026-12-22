import { TaggedError } from "better-result";

export interface ApiErrorDetail {
  code?: string;
  message?: string;
  hint?: string;
}

/**
 * The body of a failed Management API response. A request that the
 * API's validation refuses (HTTP 400) carries a list of issues in
 * `error`, not the usual code, message and hint.
 */
export interface ApiErrorBody {
  error?: ApiErrorDetail | unknown[];
}

export function apiErrorDetail(body: ApiErrorBody | undefined): ApiErrorDetail {
  const error = body?.error;
  return typeof error === "object" && error !== null && !Array.isArray(error)
    ? error
    : {};
}

/** What an error raised from a failed Management API answer reports. */
export interface ApiFailure {
  readonly why: string;
  readonly meta: Record<string, unknown> | undefined;
  /** The answer's hint, for a 4xx answer that has one. */
  readonly hint: string | undefined;
}

/**
 * A 4xx answer is the API's own message to its callers: it is shown as
 * given, and its status and code go in meta. A 5xx answer shows nothing
 * from the answer and carries its status only, as the error conventions'
 * "Errors From The Systems Below The API" says. `status` 0 is no answer.
 */
export function apiFailure(status: number, detail: ApiErrorDetail): ApiFailure {
  if (status >= 500) {
    return {
      why: `The Management API failed with status ${status}, for reasons we are not sure about. You can try again, or contact support.`,
      meta: { status },
      hint: undefined,
    };
  }
  const meta = {
    ...(status ? { status } : {}),
    ...(detail.code === undefined ? {} : { apiCode: detail.code }),
  };
  return {
    why:
      detail.message ??
      `The Management API returned status ${status || "unknown"}.`,
    meta: Object.keys(meta).length === 0 ? undefined : meta,
    hint: detail.hint,
  };
}

/**
 * A failed Management API answer, thrown by code that leaves the error
 * code to the command that raises the structured error. Its message is
 * `apiFailure`'s `why`, so a 5xx answer's text never reaches the user
 * through it, and the command reads `status` and `failure.meta` from it.
 */
export class ApiAnswerError extends TaggedError("ApiAnswerError")<{
  message: string;
  /** Which request failed, such as `Failed to list apps`. */
  summary: string | undefined;
  status: number;
  failure: ApiFailure;
}>() {
  constructor(args: {
    summary: string | undefined;
    status: number;
    detail: ApiErrorDetail;
  }) {
    const failure = apiFailure(args.status, args.detail);
    const text = failure.hint ? `${failure.why} ${failure.hint}` : failure.why;
    super({
      message: args.summary === undefined ? text : `${args.summary}: ${text}`,
      summary: args.summary,
      status: args.status,
      failure,
    });
  }

  /** The error for a failed request the caller made itself. */
  static fromResponse(
    summary: string,
    response: Response,
    error: ApiErrorBody | undefined,
  ): ApiAnswerError {
    return new ApiAnswerError({
      summary,
      status: response.status,
      detail: apiErrorDetail(error),
    });
  }
}
