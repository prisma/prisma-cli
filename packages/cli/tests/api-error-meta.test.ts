/**
 * The version policy promises that a script can tell Management API
 * failures apart by `meta.status`, and by `meta.apiCode` when the
 * response carries a code. Every site that raises an API failure code
 * from a response is pinned here.
 */
import type { CliStructuredError } from "@prisma/cli-engine/protocol";
import type { ManagementApiClient } from "@prisma/management-api-sdk";
import { describe, expect, it } from "vitest";
import { buildApiError } from "../src/commands/build/errors";
import { apiCallError as envApiError } from "../src/controllers/app-env-api";
import { repoConnectionApiError } from "../src/controllers/project";
import { addressApiError } from "../src/lib/address/address";
import { branchApiError } from "../src/lib/branch/list";
import { bucketApiError } from "../src/lib/bucket/provider";
import { databaseApiError } from "../src/lib/database/provider";
import { projectApiError } from "../src/lib/project/provider";
import {
  VariableApiError,
  variableErrorToStructured,
} from "../src/lib/variable/api";

type Body = { error: { code?: string; message: string } };
type Build = (
  response: Response,
  body: Body,
) => CliStructuredError | Promise<CliStructuredError>;

function fromResponse(
  build: (
    summary: string,
    response: Response,
    body: Body,
  ) => CliStructuredError,
): Build {
  return (response, body) => build("Failed", response, body);
}

function variable(response: Response, body: Body): CliStructuredError {
  return variableErrorToStructured(
    "Failed",
    new VariableApiError({
      status: response.status,
      code: body.error.code,
      message: body.error.message,
      hint: undefined,
    }),
    undefined,
  );
}

const SITES: readonly (readonly [string, number, Build])[] = [
  ["ADDRESS.API_ERROR", 500, fromResponse(addressApiError)],
  ["BRANCH.API_ERROR", 500, fromResponse(branchApiError)],
  ["BUCKET.API_ERROR", 500, fromResponse(bucketApiError)],
  ["BUILD.API_ERROR", 500, fromResponse(buildApiError)],
  ["PROJECT.API_ERROR", 500, fromResponse(projectApiError)],
  ["PROJECT.ENV_API_ERROR", 500, fromResponse(envApiError)],
  ["PROJECT.ENV_API_ERROR", 401, fromResponse(envApiError)],
  ["PROJECT.ENV_API_ERROR", 403, fromResponse(envApiError)],
  [
    "POSTGRES.API_ERROR",
    500,
    (response, error) =>
      databaseApiError({
        client: {} as ManagementApiClient,
        summary: "Failed",
        response,
        error,
      }),
  ],
  ["VARIABLE.API_ERROR", 500, variable],
  ["VARIABLE.AUTH_ERROR", 401, variable],
  ["VARIABLE.FORBIDDEN", 403, variable],
  ["GIT.REPO_CONNECTION_FAILED", 500, fromResponse(repoConnectionApiError)],
];

describe("API failures carry the response's status and code in meta", () => {
  it.each(
    SITES,
  )("%s (HTTP %i) carries meta.status and meta.apiCode", async (code, status, build) => {
    const error = await build(new Response(null, { status }), {
      error: { code: "upstreamFailed", message: "It failed." },
    });

    expect(error.code).toBe(code);
    expect(error.meta).toEqual({ status, apiCode: "upstreamFailed" });
  });

  it.each(
    SITES,
  )("%s (HTTP %i) carries meta.status alone when the response has no code", async (code, status, build) => {
    const error = await build(new Response(null, { status }), {
      error: { message: "It failed." },
    });

    expect(error.code).toBe(code);
    expect(error.meta).toEqual({ status });
  });
});
