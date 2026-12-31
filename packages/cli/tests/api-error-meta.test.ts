/**
 * The version policy promises that a script can tell Management API
 * failures apart: an answer in the 4xx range carries `meta.status`, and
 * `meta.apiCode` when the answer has a code. A 5xx answer carries
 * `meta.status` only and shows nothing from the answer, unless the API
 * documents that answer's message as written for the caller (the error
 * conventions, "Errors From The Systems Below The API"). Pinned here for
 * every site that raises an error from a Management API answer:
 * ADDRESS, BRANCH, BUCKET, BUILD, POSTGRES, PROJECT and VARIABLE
 * `.API_ERROR`, `PROJECT.ENV_API_ERROR`, `VARIABLE.AUTH_ERROR`,
 * `VARIABLE.FORBIDDEN`, `GIT.REPO_CONNECTION_FAILED`,
 * `PROJECT.CREATE_FAILED`, `PROJECT.RENAME_FAILED`,
 * `PROJECT.DELETE_BLOCKED`, `PROJECT.TRANSFER_REJECTED`,
 * `POSTGRES.BACKUPS_UNSUPPORTED`, `POSTGRES.RESTORE_CONFLICT`,
 * `POSTGRES.BACKUP_NOT_FOUND`, the `VARIABLE.GROUP*` codes,
 * `PROJECT.ENV_FILE_APPLY_FAILED`, the errors of `postgres connection
 * create --service` (in postgres-connect-service.test.ts), and the `service`
 * commands' `SERVICE.DEPLOY_FAILED` and `SERVICE.DELETE_FAILED`, from
 * the domain API, the compute SDK and the provider's own requests. The
 * one relayed 5xx is `build logs`' 503, which the API documents as saying
 * when to retry.
 */
import type { CliStructuredError } from "@prisma/cli-engine/protocol";
import { ApiError, DestroyAggregateError } from "@prisma/compute-sdk";
import type { ManagementApiClient } from "@prisma/management-api-sdk";
import { describe, expect, it } from "vitest";
import { buildApiError, buildLogsApiError } from "../src/commands/build/errors";
import {
  deleteFailedError,
  deployFailedError,
  domainCommandError,
} from "../src/commands/service/errors";
import type { ServiceDomainTarget } from "../src/commands/service/results";
import { apiCallError as envApiError } from "../src/controllers/app-env-api";
import { envFileApplyFailedError } from "../src/controllers/app-env-file";
import { repoConnectionApiError } from "../src/controllers/project";
import { addressApiError } from "../src/lib/address/address";
import { computeSdkError, DomainApiError } from "../src/lib/app/app-provider";
import { branchApiError } from "../src/lib/branch/list";
import { bucketApiError } from "../src/lib/bucket/provider";
import {
  backupsUnsupportedError,
  databaseApiError,
  restoreBackupNotFoundError,
  restoreConflictError,
} from "../src/lib/database/provider";
import { ApiAnswerError } from "../src/lib/management-api-error";
import {
  projectApiError,
  projectDeleteBlockedError,
  projectRenameFailedError,
  projectTransferRejectedError,
} from "../src/lib/project/provider";
import { projectCreateFailedError } from "../src/lib/project/setup";
import {
  GROUPS_NOT_ENABLED_MESSAGE,
  groupRouteError,
  groupWriteError,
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

function answerOf(answer: Answer) {
  return {
    response: new Response(null, { status: answer.status }),
    error: body(answer),
  };
}

const backupsUnsupported: Build = (answer) => {
  const { response, error } = answerOf(answer);
  return backupsUnsupportedError("db_1", response, error);
};
const restoreConflict: Build = (answer) => {
  const { response, error } = answerOf(answer);
  return restoreConflictError("db_1", response, error);
};
const backupNotFound: Build = (answer) => {
  const { response, error } = answerOf(answer);
  return restoreBackupNotFoundError(
    { backupId: "bkp_1", sourceDatabaseId: "db_1" },
    response,
    error,
  );
};

function variableGroup(
  raise: (
    response: Response,
    error: unknown,
  ) => Parameters<typeof variableErrorToStructured>[1],
): Build {
  return (answer) => {
    const { response, error } = answerOf(answer);
    return variableErrorToStructured(
      "Failed",
      raise(response, error),
      undefined,
    );
  };
}

function projectDeleteBlocked(answer: Answer): CliStructuredError {
  return projectDeleteBlockedError(
    "proj_1",
    new Response(null, { status: answer.status }),
    body(answer),
  );
}

function projectTransferRejected(answer: Answer): CliStructuredError {
  return projectTransferRejectedError(
    "proj_1",
    new Response(null, { status: answer.status }),
    body(answer),
  );
}

function projectRename(answer: Answer): CliStructuredError {
  return projectRenameFailedError(
    "web",
    new Response(null, { status: answer.status }),
    body(answer),
  );
}

function sdkApiError(answer: Answer): ApiError {
  return new ApiError({
    statusCode: answer.status,
    statusText: "",
    ...(answer.code === undefined ? {} : { code: answer.code }),
    message: API_MESSAGE,
    hint: API_HINT,
    traceHeaders: {},
  });
}

function serviceFailure(
  raise: (summary: string, cause: unknown) => CliStructuredError,
  thrown: (answer: Answer) => Error,
): Build {
  return (answer) => raise("Failed", thrown(answer));
}

const deployFailed = (summary: string, cause: unknown) =>
  deployFailedError(summary, cause, []);
const deleteFailed = (summary: string, cause: unknown) =>
  deleteFailedError(summary, cause, "web");
const fromComputeSdk = (answer: Answer) => computeSdkError(sdkApiError(answer));
const fromProviderRequest = (answer: Answer) =>
  ApiAnswerError.fromResponse(
    "Failed",
    new Response(null, { status: answer.status }),
    body(answer),
  );

const buildLogs = fromResponse(buildLogsApiError);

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
  ["BUILD.API_ERROR", 409, buildLogs],
  ["BUILD.API_ERROR", 502, buildLogs],
  ["BUILD.API_ERROR", 503, buildLogs],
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
  ["PROJECT.DELETE_BLOCKED", 400, projectDeleteBlocked],
  ["PROJECT.TRANSFER_REJECTED", 400, projectTransferRejected],
  ["POSTGRES.BACKUPS_UNSUPPORTED", 422, backupsUnsupported],
  ["POSTGRES.RESTORE_CONFLICT", 409, restoreConflict],
  ["POSTGRES.BACKUP_NOT_FOUND", 404, backupNotFound],
  [
    "VARIABLE.GROUP_NOT_FOUND",
    404,
    variableGroup((response, error) => groupRouteError("g", response, error)),
  ],
  [
    "VARIABLE.GROUP_ALREADY_EXISTS",
    409,
    variableGroup((response, error) => groupWriteError(response, error)),
  ],
  ["SERVICE.DEPLOY_FAILED", 409, domain],
  ["SERVICE.DEPLOY_FAILED", 503, domain],
  ...([409, 503] as const).flatMap((status) =>
    ([fromComputeSdk, fromProviderRequest] as const).flatMap((thrown) => [
      [
        "SERVICE.DEPLOY_FAILED",
        status,
        serviceFailure(deployFailed, thrown),
      ] as const,
      [
        "SERVICE.DELETE_FAILED",
        status,
        serviceFailure(deleteFailed, thrown),
      ] as const,
    ]),
  ),
];

/** The one 5xx answer whose message the API documents for the caller. */
const relays = (status: number, build: Build) =>
  build === buildLogs && status === 503;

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
    expect(shown.includes(API_MESSAGE)).toBe(relays(status, build));
  });
});

describe("an error that is not an API answer carries no API meta", () => {
  it("PROJECT.CREATE_FAILED does not report a system error's code as apiCode", () => {
    const refused = Object.assign(new Error("connect ECONNREFUSED"), {
      code: "ECONNREFUSED",
    });

    const error = projectCreateFailedError(
      refused,
      "web",
      { id: "wksp_1", name: "Acme" } as never,
      { nextSteps: [], permissionFix: "Grant it.", fallbackFix: "Retry." },
    );

    expect(error.meta).toBeUndefined();
    expect(error.why).toBe("connect ECONNREFUSED");
  });
});

describe("a write from a file names the answer it failed on", () => {
  it.each([
    [409, { status: 409, apiCode: "upstreamFailed" }],
    [503, { status: 503 }],
  ] as const)("PROJECT.ENV_FILE_APPLY_FAILED (HTTP %i)", (status, expected) => {
    const error = envFileApplyFailedError(
      "add",
      ".env",
      { kind: "role", role: "production" },
      undefined,
      "STRIPE_KEY",
      [],
      envApiError(
        "Failed to add STRIPE_KEY",
        new Response(null, { status }),
        body({ status, code: "upstreamFailed" }),
      ),
      undefined,
    );

    expect(error.code).toBe("PROJECT.ENV_FILE_APPLY_FAILED");
    expect(error.meta).toEqual({
      file: ".env",
      failedKey: "STRIPE_KEY",
      writtenKeys: [],
      ...expected,
    });
    expect(error.why).not.toContain(API_HINT);
  });
});

describe("a service command shows a 4xx answer as other sites do", () => {
  it.each([
    [
      "SERVICE.DEPLOY_FAILED",
      "the compute SDK",
      deployFailed,
      fromComputeSdk,
      API_MESSAGE,
    ],
    [
      "SERVICE.DEPLOY_FAILED",
      "a request",
      deployFailed,
      fromProviderRequest,
      `Failed: ${API_MESSAGE}`,
    ],
    [
      "SERVICE.DELETE_FAILED",
      "the compute SDK",
      deleteFailed,
      fromComputeSdk,
      API_MESSAGE,
    ],
    [
      "SERVICE.DELETE_FAILED",
      "a request",
      deleteFailed,
      fromProviderRequest,
      `Failed: ${API_MESSAGE}`,
    ],
  ] as const)("%s from %s: the why names the request and gives the API's message, the hint a next action", (code, _source, raise, thrown, why) => {
    const error = raise("Failed to deploy", thrown({ status: 409 }));

    expect(error.code).toBe(code);
    expect(error.why).toBe(why);
    expect(error.nextActions).toContainEqual({
      kind: "user-choice",
      label: API_HINT,
    });
  });
});

describe("a variable group answer the API models by its code", () => {
  it.each([
    ["VARIABLE.GROUP_LIMIT", 409, "quota-exceeded", API_MESSAGE],
    ["VARIABLE.GROUP_RULE_CONFLICT", 409, "rule-taken", API_MESSAGE],
    [
      "VARIABLE.GROUPS_NOT_ENABLED",
      403,
      "permission-denied",
      GROUPS_NOT_ENABLED_MESSAGE,
    ],
  ] as const)("%s (HTTP %i, %s) carries meta.status and meta.apiCode", (code, status, apiCode, message) => {
    const error = variableErrorToStructured(
      "Failed",
      status === 403
        ? groupRouteError("g", new Response(null, { status }), {
            error: { code: apiCode, message },
          })
        : groupWriteError(new Response(null, { status }), {
            error: { code: apiCode, message },
          }),
      undefined,
    );

    expect(error.code).toBe(code);
    expect(error.meta).toEqual({ status, apiCode });
  });
});

function teardown(
  failures: readonly { deploymentId: string; answer: Answer }[],
): CliStructuredError {
  return deleteFailed(
    "Failed to delete service",
    computeSdkError(
      new DestroyAggregateError({
        succeededDeploymentIds: ["dep_0"],
        failures: failures.map(({ deploymentId, answer }) => ({
          deploymentId,
          error: sdkApiError(answer),
        })),
        appDeleted: false,
      }),
    ),
  );
}

describe("service delete reports the versions its teardown could not delete", () => {
  it("lists every failed version under meta.failures, each with status, and apiCode for a 4xx", () => {
    const error = teardown([
      {
        deploymentId: "dep_1",
        answer: { status: 409, code: "upstreamFailed" },
      },
      {
        deploymentId: "dep_2",
        answer: { status: 503, code: "upstreamFailed" },
      },
    ]);

    expect(error.code).toBe("SERVICE.DELETE_FAILED");
    expect(error.meta).toEqual({
      failures: [
        { versionId: "dep_1", status: 409, apiCode: "upstreamFailed" },
        { versionId: "dep_2", status: 503 },
      ],
    });
    expect(error.why).toBe("Could not delete 2 versions: dep_1, dep_2.");
    expect(JSON.stringify([error.why, error.nextActions])).not.toContain(
      API_MESSAGE,
    );
  });

  it("keeps the same meta shape for one failed version, and gives its answer as the why and hint", () => {
    const error = teardown([
      {
        deploymentId: "dep_1",
        answer: { status: 409, code: "upstreamFailed" },
      },
    ]);

    expect(error.meta).toEqual({
      failures: [
        { versionId: "dep_1", status: 409, apiCode: "upstreamFailed" },
      ],
    });
    expect(error.why).toBe(`Could not delete version dep_1: ${API_MESSAGE}`);
    expect(error.nextActions).toContainEqual({
      kind: "user-choice",
      label: API_HINT,
    });
  });

  it("shows nothing from a lone 5xx answer", () => {
    const error = teardown([
      {
        deploymentId: "dep_1",
        answer: { status: 503, code: "upstreamFailed" },
      },
    ]);

    expect(error.meta).toEqual({
      failures: [{ versionId: "dep_1", status: 503 }],
    });
    expect(JSON.stringify([error.why, error.nextActions])).not.toContain(
      API_MESSAGE,
    );
    expect(JSON.stringify(error.nextActions)).not.toContain(API_HINT);
  });
});
