/** The failures of `postgres connection create --service`, and of
 *  `connection rotate` for a connection that a Service uses. */
import { CliStructuredError } from "@prisma/cli-engine/protocol";
import { isAddress } from "../../lib/address/address";
import type {
  DatabaseConnectionShowRecord,
  FailedRedeploy,
} from "../../lib/database/provider";
import { formatShellCommand } from "../../shell-command";
import type {
  DatabaseConnectionSummary,
  DatabaseSummary,
} from "../../types/database";
import { adviceAction, runCommandAction } from "../service/errors";
import type { ServiceSummary } from "../service/results";

const NOT_KEY_CHARACTERS = /[^A-Z0-9]+/g;
const NOT_KEY_EDGES = /^[0-9_]+|_+$/g;

/** The Project and Branch a command was given. */
export interface Scope {
  readonly project?: string;
  readonly branch?: string;
}

/** What `postgres connection create --service` was given. */
export interface ConnectRequest {
  readonly database: string;
  readonly service: string;
  readonly variable: string;
  readonly pooled: boolean;
  readonly name: string | undefined;
  readonly scope: Scope;
}

type Meta = Record<string, unknown> | undefined;

function scopeWords({ project, branch }: Scope): string[] {
  return [
    ...(project === undefined ? [] : ["--project", project]),
    ...(branch === undefined ? [] : ["--branch", branch]),
  ];
}

export function openServiceCommand(service: string, scope: Scope): string {
  return formatShellCommand([
    "service",
    "open",
    service,
    ...(isAddress(service) ? [] : scopeWords(scope)),
  ]);
}

function connectCommand(request: ConnectRequest): string {
  const { database, service, variable, pooled, name, scope } = request;
  return formatShellCommand([
    "postgres",
    "connection",
    "create",
    database,
    "--service",
    service,
    ...(variable === "DATABASE_URL" ? [] : ["--variable", variable]),
    ...(pooled ? ["--pooled"] : []),
    ...(name === undefined ? [] : ["--name", name]),
    ...scopeWords(scope),
  ]);
}

export function serviceRequiredError(
  flag: "variable" | "pooled",
  request: Omit<ConnectRequest, "service">,
): CliStructuredError {
  return new CliStructuredError(
    "CLI.INVALID_ARGUMENTS",
    `--${flag} needs --service.`,
    {
      why:
        flag === "variable"
          ? "--variable names the variable that holds the URL on a Service. No connection was created."
          : "--pooled chooses the URL that is saved on a Service. No connection was created.",
      nextActions: [
        runCommandAction(
          "Name the Service",
          connectCommand({ ...request, service: "<service>" }),
        ),
      ],
    },
  );
}

/** Another variable name for the database, such as ORDERS_DB_URL for `orders-db`. */
function otherVariable(taken: string, database: DatabaseSummary): string {
  const stem = database.name
    .toUpperCase()
    .replace(NOT_KEY_CHARACTERS, "_")
    .replace(NOT_KEY_EDGES, "");
  return stem && `${stem}_URL` !== taken ? `${stem}_URL` : `SECOND_${taken}`;
}

export function variableTakenError(
  request: ConnectRequest,
  database: DatabaseSummary,
  service: ServiceSummary,
  found: {
    /** The connection that fills the variable, when one does. */
    readonly existing?: DatabaseConnectionSummary;
    readonly meta?: Meta;
  },
): CliStructuredError {
  const { variable } = request;
  const { existing } = found;
  return new CliStructuredError(
    "VARIABLE.ALREADY_EXISTS",
    `${variable} is already set on ${service.name}.`,
    {
      why: existing
        ? `The connection ${existing.id} fills it. Nothing was changed.`
        : "Nothing was changed.",
      meta: {
        keys: [variable],
        ...(existing ? { connectionId: existing.id } : {}),
        ...found.meta,
      },
      nextActions: [
        runCommandAction(
          "Use another variable",
          connectCommand({
            ...request,
            variable: otherVariable(variable, database),
          }),
        ),
        ...(existing
          ? [
              runCommandAction(
                "Or delete that connection, then run the command again",
                `postgres connection delete ${existing.id}`,
              ),
            ]
          : [
              adviceAction(
                `Or delete ${variable} from ${service.name} in Console, then run the command again.`,
              ),
            ]),
      ],
    },
  );
}

export function branchMismatchError(
  request: ConnectRequest,
  database: DatabaseSummary,
  service: ServiceSummary,
  serviceBranch: string,
  meta: Meta,
): CliStructuredError {
  const branches =
    database.branchName === null
      ? `${service.name} is on ${serviceBranch}, and ${database.name} is not.`
      : `${database.name} is on ${database.branchName}, and ${service.name} is on ${serviceBranch}.`;
  return new CliStructuredError(
    "POSTGRES.BRANCH_MISMATCH",
    `Database "${database.name}" is on another Branch than ${service.name}.`,
    {
      why: `${branches} A Service can only use a database on its own Branch, or one on no Branch. Nothing was changed.`,
      ...(meta === undefined ? {} : { meta }),
      nextActions: [
        runCommandAction(
          `List the databases on ${serviceBranch}`,
          formatShellCommand([
            "postgres",
            "list",
            ...scopeWords({ ...request.scope, branch: serviceBranch }),
          ]),
        ),
      ],
    },
  );
}

export function noAccessError(
  database: DatabaseSummary,
  service: ServiceSummary,
  meta: Meta,
): CliStructuredError {
  return new CliStructuredError(
    "POSTGRES.API_ERROR",
    `You can't connect "${service.name}" to "${database.name}".`,
    {
      why: "This needs write access to both the Service and the database. Nothing was changed.",
      ...(meta === undefined ? {} : { meta }),
      nextActions: [
        adviceAction(
          "Ask a workspace admin for write access, then run the command again.",
        ),
      ],
    },
  );
}

/** The connection and the variable are saved; only the new version failed. */
export function connectRedeployFailedError(
  variable: string,
  database: DatabaseSummary,
  service: ServiceSummary,
  connectionId: string,
  { versionId, meta }: FailedRedeploy,
): CliStructuredError {
  return new CliStructuredError(
    "SERVICE.DEPLOY_FAILED",
    `${service.name} is connected to "${database.name}", but its new version did not go live.`,
    {
      why: [
        `${service.name} stays on its previous version, without ${variable}.`,
        `The connection ${connectionId} and the variable ${variable} on ${service.name} are saved. The next deploy uses them.`,
      ].join("\n"),
      meta: {
        connectionId,
        serviceId: service.id,
        ...(versionId === undefined ? {} : { versionId }),
        variable,
        ...meta,
      },
      nextActions: [
        ...(versionId === undefined
          ? []
          : [
              runCommandAction(
                "Read the logs",
                `service logs --version-id ${versionId}`,
              ),
            ]),
        runCommandAction(
          versionId === undefined
            ? `Deploy ${service.name}`
            : "Fix the app, then deploy",
          "deploy",
        ),
        runCommandAction(
          "Or disconnect",
          `postgres connection delete ${connectionId}`,
        ),
      ],
    },
  );
}

/** `connection rotate` for a connection that a Service uses. */
export function connectionInUseError(
  { id, database, variables }: DatabaseConnectionShowRecord,
  service: ServiceSummary,
): CliStructuredError {
  return new CliStructuredError(
    "POSTGRES.CONNECTION_IN_USE",
    `Service "${service.name}" uses this connection, so it can't be rotated.`,
    {
      why: `Rotating deletes the credentials that ${service.name} runs with. Nothing was changed.`,
      meta: { connectionId: id, serviceId: service.id },
      nextActions: [
        runCommandAction(
          "Delete the connection",
          `postgres connection delete ${id}`,
        ),
        runCommandAction(
          `Then connect ${service.name} again; add --branch if it is on a preview Branch`,
          connectCommand({
            database: database.id,
            service: service.id,
            variable: variables[0]?.key ?? "DATABASE_URL",
            pooled: variables[0]?.pooled ?? false,
            name: undefined,
            scope: {},
          }),
        ),
      ],
    },
  );
}
