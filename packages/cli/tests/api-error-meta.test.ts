/**
 * The version policy promises that a script can tell Management API
 * failures apart: an answer in the 4xx range carries `meta.status`, and
 * `meta.apiCode` when the answer has a code. A 5xx answer carries
 * `meta.status` only and shows nothing from the answer (the error
 * conventions, "Errors From The Systems Below The API"). Pinned here for
 * every site that raises an error from a Management API answer:
 * ADDRESS, BRANCH, BUCKET, BUILD, POSTGRES, PROJECT and VARIABLE
 * `.API_ERROR`, `PROJECT.ENV_API_ERROR`, `VARIABLE.AUTH_ERROR`,
 * `VARIABLE.FORBIDDEN`, `GIT.REPO_CONNECTION_FAILED`,
 * `PROJECT.CREATE_FAILED`, `PROJECT.RENAME_FAILED`, and
 * `SERVICE.DEPLOY_FAILED` from the `service domain` commands.
 * `BUILD.API_ERROR` shows a 5xx answer's message: for `build logs` it says
 * how long GitHub's rate limit lasts.
 */
import type { CliStructuredError } from "@prisma/cli-engine/protocol";
import { ApiError } from "@prisma/compute-sdk";
import type { ManagementApiClient } from "@prisma/management-api-sdk";
import { describe, expect, it } from "vitest";
import { buildApiError } from "../src/commands/build/errors";
import { domainCommandError } from "../src/commands/service/errors";
import type { ServiceDomainTarget } from "../src/commands/service/results";
import { apiCallError as envApiError } from "../src/controllers/app-env-api";
import { repoConnectionApiError } from "../src/controllers/project";
import { addressApiError } from "../src/lib/address/address";
import { DomainApiError } from "../src/lib/app/app-provider";
import { branchApiError } from "../src/lib/branch/list";
import { bucketApiError } from "../src/lib/bucket/provider";
import { databaseApiError } from "../src/lib/database/provider";
import {
  projectApiError,
  projectRenameFailedError,
} from "../src/lib/project/provider";
import { projectCreateFailedError } from "../src/lib/project/setup";
import {
  VariableApiError,
  variableErrorToStructured,
} from "../src/lib/variable/api";

const API_MESSAGE = "The upstream said no.";
const API_HINT = "Ask the upstream nicely.";

interface Answer {
  readonly status: number;
  readonly code?: string;
}

type Build = (
  answer: Answer,
) => CliStructuredError | Promise<CliStructuredError>;

function body(answer: Answer) {
  return {
    error: {
      ...(answer.code === undefined ? {} : { code: answer.code }),
      message: API_MESSAGE,
      hint: API_HINT,
    },
  };
}

function fromResponse(
  build: (
    summary: string,
    response: Response,
    error: ReturnType<typeof body>,
  ) => CliStructuredError,
): Build {
  return (answer) =>
    build(
      "Failed",
      new Response(null, { status: answer.status }),
      body(answer),
    );
}

function variable(answer: Answer): CliStructuredError {
  return variableErrorToStructured(
    "Failed",
    new VariableApiError({
      status: answer.status,
      code: answer.code,
      message: API_MESSAGE,
      hint: API_HINT,
    }),
    undefined,
  );
}

const TARGET = {
  workspace: { id: "wksp_1", name: "Acme" },
  project: { id: "proj_1", name: "web" },
  branch: { name: "main", id: "br_1", role: "production" },
  service: { id: "svc_1", name: "web" },
} as unknown as ServiceDomainTarget;

function domain(answer: Answer): CliStructuredError {
  return domainCommandError(
    "delete",
    new DomainApiError({
      summary: "Failed",
      status: answer.status,
      code: answer.code ?? null,
      message: API_MESSAGE,
      hint: API_HINT,
    }),
    "shop.example.com",
    TARGET,
  );
}

function projectCreate(answer: Answer): CliStructuredError {
  return projectCreateFailedError(
    new ApiError({
      statusCode: answer.status,
      statusText: "",
      ...(answer.code === undefined ? {} : { code: answer.code }),
      message: API_MESSAGE,
      hint: API_HINT,
      traceHeaders: {},
    }),
    "web",
    { id: "wksp_1", name: "Acme" } as never,
    { nextSteps: [], permissionFix: "Grant it.", fallbackFix: "Retry." },
  );
}

function projectRename(answer: Answer): CliStructuredError {
  return projectRenameFailedError(
    "web",
    new Response(null, { status: answer.status }),
    body(answer),
  );
}

/** Each site, with the 4xx and 5xx answers it raises its code for. */
const SITES: readonly (readonly [string, number, Build])[] = [
  ["ADDRESS.API_ERROR", 409, fromResponse(addressApiError)],
  ["ADDRESS.API_ERROR", 503, fromResponse(addressApiError)],
  ["BRANCH.API_ERROR", 409, fromResponse(branchApiError)],
  ["BRANCH.API_ERROR", 503, fromResponse(branchApiError)],
  ["BUCKET.API_ERROR", 409, fromResponse(bucketApiError)],
  ["BUCKET.API_ERROR", 503, fromResponse(bucketApiError)],
  ["BUILD.API_ERROR", 409, fromResponse(buildApiError)],
  ["BUILD.API_ERROR", 503, fromResponse(buildApiError)],
  ["PROJECT.API_ERROR", 409, fromResponse(projectApiError)],
  ["PROJECT.API_ERROR", 503, fromResponse(projectApiError)],
  ["PROJECT.ENV_API_ERROR", 401, fromResponse(envApiError)],
  ["PROJECT.ENV_API_ERROR", 403, fromResponse(envApiError)],
  ["PROJECT.ENV_API_ERROR", 409, fromResponse(envApiError)],
  ["PROJECT.ENV_API_ERROR", 503, fromResponse(envApiError)],
  ...([409, 503] as const).map(
    (status) =>
      [
        "POSTGRES.API_ERROR",
        status,
        ({ code }: Answer) =>
          databaseApiError({
            client: {} as ManagementApiClient,
            summary: "Failed",
            response: new Response(null, { status }),
            error: body({ status, code }),
          }),
      ] as const,
  ),
  ["VARIABLE.AUTH_ERROR", 401, variable],
  ["VARIABLE.FORBIDDEN", 403, variable],
  ["VARIABLE.API_ERROR", 409, variable],
  ["VARIABLE.API_ERROR", 503, variable],
  ["GIT.REPO_CONNECTION_FAILED", 409, fromResponse(repoConnectionApiError)],
  ["GIT.REPO_CONNECTION_FAILED", 503, fromResponse(repoConnectionApiError)],
  ["PROJECT.CREATE_FAILED", 409, projectCreate],
  ["PROJECT.CREATE_FAILED", 503, projectCreate],
  ["PROJECT.RENAME_FAILED", 400, projectRename],
  ["PROJECT.RENAME_FAILED", 422, projectRename],
  ["SERVICE.DEPLOY_FAILED", 409, domain],
  ["SERVICE.DEPLOY_FAILED", 503, domain],
];

/** Sites whose 5xx answer's message is meant for the user. */
const RELAYS_SERVER_MESSAGE = new Set(["BUILD.API_ERROR"]);

const CLIENT_ERRORS = SITES.filter(([, status]) => status < 500);
const SERVER_ERRORS = SITES.filter(([, status]) => status >= 500);

describe("a 4xx answer carries meta.status, and meta.apiCode when it has a code", () => {
  it.each(CLIENT_ERRORS)("%s (HTTP %i)", async (code, status, build) => {
    const withCode = await build({ status, code: "upstreamFailed" });
    const withoutCode = await build({ status });

    expect(withCode.code).toBe(code);
    expect(withCode.meta).toEqual({ status, apiCode: "upstreamFailed" });
    expect(withoutCode.meta).toEqual({ status });
  });
});

describe("a 5xx answer carries meta.status only, and shows nothing from the answer except where the site says", () => {
  it.each(SERVER_ERRORS)("%s (HTTP %i)", async (code, status, build) => {
    const error = await build({ status, code: "upstreamFailed" });

    expect(error.code).toBe(code);
    expect(error.meta).toEqual({ status });
    const shown = JSON.stringify([error.message, error.why, error.nextActions]);
    expect(shown).not.toContain(API_HINT);
    expect(shown.includes(API_MESSAGE)).toBe(RELAYS_SERVER_MESSAGE.has(code));
  });
});
