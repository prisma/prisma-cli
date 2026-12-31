// biome-ignore-all lint/performance/noAwaitInLoops: Database pagination requests must run sequentially.
import {
  CliStructuredError,
  type NextAction,
} from "@prisma/cli-engine/protocol";
import type { ManagementApiClient, paths } from "@prisma/management-api-sdk";

import { CLI_NAME } from "../../cli-name";
import type {
  DatabaseConnectionSummary,
  DatabaseSummary,
  DatabaseUsageMetric,
  DatabaseUsageMetrics,
  DatabaseUsagePeriod,
} from "../../types/database";
import {
  type ApiErrorBody,
  type ApiFailure,
  apiErrorDetail,
  apiFailure,
} from "../management-api-error";

export interface DatabaseCreateInput {
  projectId: string;
  name: string;
  /** The Branch's git name. The API creates the Branch when it does not
   *  exist. */
  branchName?: string;
  /** The id of a Branch that exists. Used in place of `branchName`. */
  branchId?: string;
  region?: string;
  /** Creates the database from another one's data at a time, instead of empty. */
  pointInTime?: { databaseId: string; targetTime: string };
  signal?: AbortSignal;
}

type WorkspaceSubscriptionDetails =
  paths["/v1/workspaces/{id}/subscription"]["get"]["responses"][200]["content"]["application/json"]["data"];
export const SUBSCRIPTION_LOOKUP_TIMEOUT_MS = 3_000;

export interface DatabaseConnectionCreateInput {
  databaseId: string;
  name: string;
  signal?: AbortSignal;
}

export interface ServiceConnectInput {
  databaseId: string;
  serviceId: string;
  /** The API uses the Service's name when it is left out. */
  name?: string;
  variable: string;
  pooled: boolean;
  signal?: AbortSignal;
}

/** The new version of a Service that the API could not put live. */
export interface FailedRedeploy {
  /** Left out when the API could not create the version. */
  versionId?: string;
  meta: Record<string, unknown> | undefined;
}

/** What the API answered to connecting a Service to a database. Every
 *  other answer is thrown. */
export type ServiceConnectOutcome =
  | { status: "connected"; connection: DatabaseConnectionSummary }
  /** The connection and the variable are saved. */
  | {
      status: "redeploy-failed";
      connectionId: string;
      redeploy: FailedRedeploy;
    }
  /** Nothing is saved. */
  | {
      status: "variable-taken" | "other-branch" | "no-access";
      meta: Record<string, unknown> | undefined;
    };

export interface DatabaseConnectionShowRecord
  extends DatabaseConnectionSummary {
  database: { id: string; name: string };
}

export interface DatabaseCreateRecord {
  database: DatabaseSummary;
  connection: DatabaseConnectionSummary;
  connectionString: string;
  directConnectionString?: string;
}

export interface DatabaseConnectionCreateRecord {
  connection: DatabaseConnectionSummary;
  connectionString: string;
  directConnectionString?: string;
}

export interface DatabaseUsageRecord {
  period: DatabaseUsagePeriod;
  metrics: DatabaseUsageMetrics;
  generatedAt: string | null;
}

export interface DatabaseBackupRecord {
  id: string;
  backupType: string;
  status: string;
  size: number | null;
  createdAt: string;
}

export interface DatabaseBackupListRecord {
  backups: DatabaseBackupRecord[];
  retentionDays: number | null;
  hasMore: boolean;
}

/**
 * Point-in-time recovery: the times a database's data can be restored
 * to, into a new database. `availableOnPlan` is null when the API did not
 * say; `window` is null until the first backup completes, when the database
 * does not support it, or when the plan has no point-in-time recovery.
 */
export interface DatabasePitrRecord {
  availableOnPlan: boolean | null;
  window: { oldest: string; newest: string } | null;
}

export interface DatabaseRestoreInput {
  targetDatabaseId: string;
  sourceDatabaseId: string;
  backupId: string;
  projectId: string;
  signal?: AbortSignal;
}

export interface DatabaseConnectionRotateRecord {
  connection: DatabaseConnectionSummary;
  database: { id: string; name: string } | null;
  connectionString: string;
  directConnectionString?: string;
}

export interface DatabaseProvider {
  listDatabases(options: {
    projectId: string;
    branchName?: string;
    signal?: AbortSignal;
  }): Promise<DatabaseSummary[]>;
  showDatabase(
    databaseId: string,
    options?: {
      projectId?: string;
      signal?: AbortSignal;
    },
  ): Promise<DatabaseSummary | null>;
  createDatabase(options: DatabaseCreateInput): Promise<DatabaseCreateRecord>;
  removeDatabase(
    databaseId: string,
    options?: { signal?: AbortSignal },
  ): Promise<void>;
  listConnections(
    databaseId: string,
    options?: { signal?: AbortSignal },
  ): Promise<DatabaseConnectionSummary[]>;
  createConnection(
    options: DatabaseConnectionCreateInput,
  ): Promise<DatabaseConnectionCreateRecord>;
  /** Every connection that a Service uses. */
  listServiceConnections(
    serviceId: string,
    options?: { signal?: AbortSignal },
  ): Promise<DatabaseConnectionSummary[]>;
  /** `failureSummary` says which command could not read it. */
  showConnection(
    connectionId: string,
    options: { failureSummary: string; signal?: AbortSignal },
  ): Promise<DatabaseConnectionShowRecord>;
  /** Creates a connection, saves its URL as a variable on the Service and
   *  redeploys the Service. */
  connectService(options: ServiceConnectInput): Promise<ServiceConnectOutcome>;
  /** Deletes the connection. When a Service uses it, also deletes its
   *  variables and redeploys the Service; the result is the redeploy that
   *  failed, if it did. */
  removeConnection(
    connectionId: string,
    options?: { signal?: AbortSignal },
  ): Promise<FailedRedeploy | null>;
  getUsage(
    databaseId: string,
    options?: {
      from?: string;
      to?: string;
      signal?: AbortSignal;
    },
  ): Promise<DatabaseUsageRecord>;
  listBackups(
    databaseId: string,
    options?: {
      limit?: number;
      signal?: AbortSignal;
    },
  ): Promise<DatabaseBackupListRecord>;
  getPitrWindow(
    databaseId: string,
    options?: { signal?: AbortSignal },
  ): Promise<DatabasePitrRecord>;
  restoreDatabase(options: DatabaseRestoreInput): Promise<DatabaseSummary>;
  rotateConnection(
    connectionId: string,
    options?: { signal?: AbortSignal },
  ): Promise<DatabaseConnectionRotateRecord>;
}

interface RawRegion {
  id?: string | null;
  name?: string | null;
}

interface RawBranch {
  id?: string | null;
  gitName?: string | null;
  name?: string | null;
}

interface RawConnectionEndpoint {
  connectionString?: string | null;
}

interface RawDatabaseConnectionRecord {
  id: string;
  name?: string | null;
  databaseId?: string | null;
  createdAt?: string | null;
  connectionString?: string | null;
  endpoints?: {
    pooled?: RawConnectionEndpoint | null;
    direct?: RawConnectionEndpoint | null;
    accelerate?: RawConnectionEndpoint | null;
  } | null;
  database?: {
    id?: string | null;
    name?: string | null;
  } | null;
  service?: { id: string; name: string } | null;
  variables?: { key: string; endpoint: "direct" | "pooled" }[];
}

interface RawDatabaseUsageRecord {
  period?: {
    start?: string | null;
    end?: string | null;
  } | null;
  metrics?: {
    operations?: { used?: number | null; unit?: string | null } | null;
    storage?: { used?: number | null; unit?: string | null } | null;
  } | null;
  generatedAt?: string | null;
}

interface RawDatabaseBackupRecord {
  id: string;
  backupType?: string | null;
  status?: string | null;
  size?: number | null;
  createdAt?: string | null;
}

interface RawDatabaseBackupListBody {
  data?: RawDatabaseBackupRecord[] | null;
  meta?: { backupRetentionDays?: number | null } | null;
  pagination?: { hasMore?: boolean | null } | null;
}

interface RawDatabasePitrBody {
  data?: {
    window?: { oldest?: string | null; newest?: string | null } | null;
  } | null;
  meta?: { availableOnPlan?: boolean | null } | null;
}

interface RawDatabaseRecord {
  id: string;
  name: string;
  projectId?: string | null;
  branchId?: string | null;
  branchGitName?: string | null;
  branchName?: string | null;
  branch?: RawBranch | null;
  region?: RawRegion | string | null;
  regionId?: string | null;
  status?: string | null;
  isDefault?: boolean | null;
  createdAt?: string | null;
  connections?: RawDatabaseConnectionRecord[] | null;
}

const VERBOSE_LOG_FIX =
  "Re-run with --log-level verbose for the underlying API response details.";

function userChoice(label: string): NextAction {
  return { kind: "user-choice", label };
}

function runCommand(command: string): NextAction {
  return { kind: "run-command", label: command, command };
}

/** The Branch a new database goes on: by id, or by git name. Without
 *  either, the API uses the project's default Branch. */
function createBranchField(
  options: DatabaseCreateInput,
): { branchId: string } | { branchGitName: string } | Record<string, never> {
  if (options.branchId) return { branchId: options.branchId };
  if (options.branchName) return { branchGitName: options.branchName };
  return {};
}

export function createManagementDatabaseProvider(
  client: ManagementApiClient,
  options?: {
    workspaceId?: string;
  },
): DatabaseProvider {
  const toDatabaseApiError = (
    summary: string,
    response: Response | undefined,
    error: ApiErrorBody | undefined,
    signal?: AbortSignal,
  ) =>
    databaseApiError({
      client,
      workspaceId: options?.workspaceId,
      summary,
      response,
      error,
      signal,
    });

  return {
    async listDatabases(options) {
      const databases: RawDatabaseRecord[] = [];
      let cursor: string | undefined;

      // eslint-disable-next-line no-constant-condition
      while (true) {
        const result = await client.GET("/v1/databases", {
          params: {
            query: {
              projectId: options.projectId,
              branchGitName: options.branchName,
              cursor,
            },
          },
          signal: options.signal,
        });
        if (result.error || !result.data) {
          throw await toDatabaseApiError(
            "Failed to list databases",
            result.response,
            result.error,
            options.signal,
          );
        }

        databases.push(...(result.data.data as RawDatabaseRecord[]));

        if (
          !result.data.pagination.hasMore ||
          !result.data.pagination.nextCursor
        ) {
          break;
        }
        cursor = result.data.pagination.nextCursor;
      }

      return databases.map((database) =>
        normalizeDatabase(database, options.projectId),
      );
    },

    async showDatabase(databaseId, options) {
      const result = await client.GET("/v1/databases/{databaseId}", {
        params: {
          path: { databaseId },
        },
        signal: options?.signal,
      });
      if (
        result.response?.status === 404 &&
        !isPlanLimitApiError(result.error)
      ) {
        return null;
      }
      if (result.error || !result.data) {
        throw await toDatabaseApiError(
          "Failed to show database",
          result.response,
          result.error,
          options?.signal,
        );
      }

      const database = result.data.data as RawDatabaseRecord;
      return normalizeDatabase(
        database,
        requireDatabaseProjectId(database, options?.projectId),
      );
    },

    async createDatabase(options) {
      const result = await client.POST("/v1/databases", {
        body: {
          projectId: options.projectId,
          name: options.name,
          source: options.pointInTime
            ? { type: "pitr", ...options.pointInTime }
            : { type: "empty" },
          ...createBranchField(options),
          ...(options.region ? { region: options.region } : {}),
        } as never,
        signal: options.signal,
      });
      if (result.error || !result.data) {
        throw await toDatabaseApiError(
          "Failed to create database",
          result.response,
          result.error,
          options.signal,
        );
      }

      return normalizeCreatedDatabase(
        result.data.data as RawDatabaseRecord,
        options.projectId,
      );
    },

    async removeDatabase(databaseId, options) {
      const result = await client.DELETE("/v1/databases/{databaseId}", {
        params: {
          path: { databaseId },
        },
        signal: options?.signal,
      });
      if (result.error) {
        throw await toDatabaseApiError(
          "Failed to delete database",
          result.response,
          result.error,
          options?.signal,
        );
      }
    },

    async listConnections(databaseId, options) {
      const result = await client.GET(
        "/v1/databases/{databaseId}/connections",
        {
          params: {
            path: { databaseId },
          },
          signal: options?.signal,
        },
      );
      if (result.error || !result.data) {
        throw await toDatabaseApiError(
          "Failed to list database connections",
          result.response,
          result.error,
          options?.signal,
        );
      }

      return result.data.data.map((connection) =>
        normalizeConnection(connection, databaseId),
      );
    },

    async listServiceConnections(serviceId, options) {
      const connections: DatabaseConnectionSummary[] = [];
      let cursor: string | undefined;

      while (true) {
        const result = await client.GET("/v1/connections", {
          params: { query: { serviceId, cursor } },
          signal: options?.signal,
        });
        if (result.error || !result.data) {
          throw await toDatabaseApiError(
            "Failed to list the Service's connections",
            result.response,
            result.error,
            options?.signal,
          );
        }

        connections.push(
          ...result.data.data.map((connection) =>
            normalizeConnection(connection, connection.database.id),
          ),
        );

        if (
          !result.data.pagination.hasMore ||
          !result.data.pagination.nextCursor
        ) {
          return connections;
        }
        cursor = result.data.pagination.nextCursor;
      }
    },

    async showConnection(connectionId, options) {
      const result = await client.GET("/v1/connections/{id}", {
        params: { path: { id: connectionId } },
        signal: options.signal,
      });
      if (result.error || !result.data) {
        throw await toDatabaseApiError(
          options.failureSummary,
          result.response,
          result.error,
          options.signal,
        );
      }

      const { database, ...connection } = result.data.data;
      return { ...normalizeConnection(connection, database.id), database };
    },

    async connectService(options) {
      const result = await client.POST("/v1/connections", {
        body: {
          databaseId: options.databaseId,
          serviceId: options.serviceId,
          ...(options.name ? { name: options.name } : {}),
          variableKey: options.variable,
          variableEndpoint: options.pooled ? "pooled" : "direct",
        },
        signal: options.signal,
      });
      if (result.data) {
        return {
          status: "connected",
          connection: normalizeConnection(result.data.data, options.databaseId),
        };
      }

      const status = result.response.status;
      const detail = apiErrorDetail(result.error);
      const { meta } = apiFailure(status, detail);
      if (
        isDeploymentFailedBody(result.error) &&
        result.error.error.connectionId
      ) {
        return {
          status: "redeploy-failed",
          connectionId: result.error.error.connectionId,
          redeploy: failedRedeploy(status, result.error),
        };
      }
      switch (detail.code) {
        case "variable-key-taken":
          return { status: "variable-taken", meta };
        case "database-on-another-branch":
          return { status: "other-branch", meta };
      }
      // The Service and the database were both just read, so a 404 here is
      // the API refusing the change.
      if (status === 404 && !isPlanLimitApiError(result.error)) {
        return { status: "no-access", meta };
      }
      throw await toDatabaseApiError(
        "Failed to connect the Service to the database",
        result.response,
        result.error,
        options.signal,
      );
    },

    async createConnection(options) {
      const result = await client.POST(
        "/v1/databases/{databaseId}/connections",
        {
          params: {
            path: { databaseId: options.databaseId },
          },
          body: {
            name: options.name,
          } as never,
          signal: options.signal,
        },
      );
      if (result.error || !result.data) {
        throw await toDatabaseApiError(
          "Failed to create database connection",
          result.response,
          result.error,
          options.signal,
        );
      }

      return normalizeCreatedConnection(
        result.data.data as RawDatabaseConnectionRecord,
        options.databaseId,
      );
    },

    async removeConnection(connectionId, options) {
      const result = await client.DELETE("/v1/connections/{id}", {
        params: {
          path: { id: connectionId },
        },
        signal: options?.signal,
      });
      if (result.error) {
        if (isDeploymentFailedBody(result.error)) {
          return failedRedeploy(result.response.status, result.error);
        }
        throw await toDatabaseApiError(
          "Failed to delete database connection",
          result.response,
          result.error,
          options?.signal,
        );
      }
      return null;
    },

    async getUsage(databaseId, options) {
      const result = await client.GET("/v1/databases/{databaseId}/usage", {
        params: {
          path: { databaseId },
          query: {
            ...(options?.from ? { startDate: options.from } : {}),
            ...(options?.to ? { endDate: options.to } : {}),
          },
        },
        signal: options?.signal,
      });
      if (result.error || !result.data) {
        throw await toDatabaseApiError(
          "Failed to fetch database usage",
          result.response,
          result.error,
          options?.signal,
        );
      }

      return normalizeUsage(result.data as RawDatabaseUsageRecord);
    },

    async listBackups(databaseId, options) {
      const result = await client.GET("/v1/databases/{databaseId}/backups", {
        params: {
          path: { databaseId },
          query: {
            ...(options?.limit !== undefined ? { limit: options.limit } : {}),
          },
        },
        signal: options?.signal,
      });
      if (
        result.response?.status === 422 &&
        !isPlanLimitApiError(result.error)
      ) {
        throw backupsUnsupportedError(
          databaseId,
          result.response,
          result.error,
        );
      }
      if (result.error || !result.data) {
        throw await toDatabaseApiError(
          "Failed to list database backups",
          result.response,
          result.error,
          options?.signal,
        );
      }

      return normalizeBackupList(result.data as RawDatabaseBackupListBody);
    },

    async getPitrWindow(databaseId, options) {
      const result = await client.GET(
        "/v1/databases/{databaseId}/backups/pitr",
        {
          params: { path: { databaseId } },
          signal: options?.signal,
        },
      );
      if (result.error || !result.data) {
        throw await toDatabaseApiError(
          "Failed to read the point-in-time recovery window",
          result.response,
          result.error,
          options?.signal,
        );
      }

      return normalizePitrWindow(result.data as RawDatabasePitrBody);
    },

    async restoreDatabase(options) {
      const result = await client.POST(
        "/v1/databases/{targetDatabaseId}/restore",
        {
          params: {
            path: { targetDatabaseId: options.targetDatabaseId },
          },
          body: {
            source: {
              type: "backup",
              databaseId: options.sourceDatabaseId,
              backupId: options.backupId,
            },
          },
          signal: options.signal,
        },
      );
      if (
        result.response?.status === 409 &&
        !isPlanLimitApiError(result.error)
      ) {
        throw restoreConflictError(
          options.targetDatabaseId,
          result.response,
          result.error,
        );
      }
      // Target and source databases are resolved before this call, so a 404
      // here identifies the backup.
      if (
        result.response?.status === 404 &&
        !isPlanLimitApiError(result.error)
      ) {
        throw restoreBackupNotFoundError(
          options,
          result.response,
          result.error,
        );
      }
      if (result.error || !result.data) {
        throw await toDatabaseApiError(
          "Failed to restore database",
          result.response,
          result.error,
          options.signal,
        );
      }

      return normalizeDatabase(
        result.data.data as RawDatabaseRecord,
        options.projectId,
      );
    },

    async rotateConnection(connectionId, options) {
      const result = await client.POST("/v1/connections/{id}/rotate", {
        params: {
          path: { id: connectionId },
        },
        signal: options?.signal,
      });
      if (result.error || !result.data) {
        throw await toDatabaseApiError(
          "Failed to rotate database connection",
          result.response,
          result.error,
          options?.signal,
        );
      }

      return normalizeRotatedConnection(
        result.data.data as RawDatabaseConnectionRecord,
      );
    },
  };
}

export function normalizeDatabase(
  database: RawDatabaseRecord,
  fallbackProjectId: string,
): DatabaseSummary {
  return {
    id: database.id,
    name: database.name,
    projectId: database.projectId ?? fallbackProjectId,
    branchId: database.branchId ?? database.branch?.id ?? null,
    branchName:
      database.branchGitName ??
      database.branchName ??
      database.branch?.gitName ??
      database.branch?.name ??
      null,
    region: normalizeRegion(database),
    status: database.status ?? null,
    isDefault: database.isDefault ?? null,
    createdAt: database.createdAt ?? null,
  };
}

export function normalizeConnection(
  connection: Omit<RawDatabaseConnectionRecord, "endpoints">,
  fallbackDatabaseId: string,
): DatabaseConnectionSummary {
  return {
    id: connection.id,
    name: connection.name ?? connection.id,
    databaseId: connection.databaseId ?? fallbackDatabaseId,
    createdAt: connection.createdAt ?? null,
    service: connection.service
      ? { id: connection.service.id, name: connection.service.name }
      : null,
    variables: (connection.variables ?? []).map(({ key, endpoint }) => ({
      key,
      pooled: endpoint === "pooled",
    })),
  };
}

export function normalizeCreatedDatabase(
  database: RawDatabaseRecord,
  fallbackProjectId: string,
): DatabaseCreateRecord {
  const rawConnection = database.connections?.[0];
  if (!rawConnection) {
    throw new CliStructuredError(
      "POSTGRES.CONNECTION_MISSING",
      "Created database did not return a connection string",
      {
        why: "The Management API created the database but did not include the one-time connection payload.",
        nextActions: [
          userChoice(
            `Create a connection explicitly with ${CLI_NAME} postgres connection create <database>.`,
          ),
          runCommand(`${CLI_NAME} postgres connection create ${database.id}`),
        ],
      },
    );
  }

  return {
    database: normalizeDatabase(database, fallbackProjectId),
    ...normalizeCreatedConnection(rawConnection, database.id),
  };
}

export function normalizeCreatedConnection(
  connection: RawDatabaseConnectionRecord,
  fallbackDatabaseId: string,
): DatabaseConnectionCreateRecord {
  const connectionString = extractConnectionString(connection);
  if (!connectionString) {
    throw new CliStructuredError(
      "POSTGRES.CONNECTION_STRING_MISSING",
      "Created connection did not return a connection string",
      {
        why: "Database connection strings are one-time-view secrets, but the Management API did not include one in this create response.",
        nextActions: [
          userChoice(
            "Create another database connection and store the returned URL immediately.",
          ),
          runCommand(
            `${CLI_NAME} postgres connection create ${fallbackDatabaseId}`,
          ),
        ],
      },
    );
  }

  return {
    connection: normalizeConnection(connection, fallbackDatabaseId),
    connectionString,
    directConnectionString: extractDirectConnectionString(
      connection,
      connectionString,
    ),
  };
}

function normalizeRegion(database: RawDatabaseRecord): string | null {
  if (typeof database.region === "string") {
    return database.region;
  }
  return database.region?.id ?? database.regionId ?? null;
}

function requireDatabaseProjectId(
  database: RawDatabaseRecord,
  fallbackProjectId: string | undefined,
): string {
  const projectId = database.projectId ?? fallbackProjectId;
  if (projectId) {
    return projectId;
  }

  throw new CliStructuredError(
    "POSTGRES.RESPONSE_INVALID",
    "Database response did not include a project id",
    {
      why: "The Management API returned database metadata without project context.",
      nextActions: [userChoice(VERBOSE_LOG_FIX)],
    },
  );
}

function extractConnectionString(
  connection: RawDatabaseConnectionRecord,
): string | null {
  return (
    connection.endpoints?.pooled?.connectionString ??
    connection.connectionString ??
    connection.endpoints?.direct?.connectionString ??
    connection.endpoints?.accelerate?.connectionString ??
    null
  );
}

/** Only beside a pooled URL: the card calls the other URL the pooled one. */
function extractDirectConnectionString(
  connection: RawDatabaseConnectionRecord,
  connectionString: string,
): string | undefined {
  const direct = connection.endpoints?.direct?.connectionString;
  const pooled = connection.endpoints?.pooled?.connectionString;
  return pooled === connectionString && direct && direct !== pooled
    ? direct
    : undefined;
}

/** Absence is carried, not filled in. A `0` here reached the card, the
 *  stdout lane and the json record as though the API had measured it, and
 *  "you used nothing" is the answer a user acts on. The unit is the same
 *  problem an order of magnitude worse: `GiB` was a guess, and a value the
 *  API denominates in bytes would print against it unchanged. */
function normalizeUsageMetric(
  metric: { used?: number | null; unit?: string | null } | null | undefined,
): DatabaseUsageMetric {
  return { used: metric?.used ?? null, unit: metric?.unit ?? null };
}

export function normalizeUsage(
  usage: RawDatabaseUsageRecord,
): DatabaseUsageRecord {
  return {
    period: {
      start: usage.period?.start ?? null,
      end: usage.period?.end ?? null,
    },
    metrics: {
      operations: normalizeUsageMetric(usage.metrics?.operations),
      storage: normalizeUsageMetric(usage.metrics?.storage),
    },
    generatedAt: usage.generatedAt ?? null,
  };
}

export function normalizeBackupList(
  body: RawDatabaseBackupListBody,
): DatabaseBackupListRecord {
  return {
    backups: (body.data ?? []).map((backup) => ({
      id: backup.id,
      // Absence is carried, not renamed: "unknown" here reached the json
      // envelope as though the API had said it, and a consumer could not
      // tell it from a real value. The human table supplies the word.
      backupType: backup.backupType ?? "",
      status: backup.status ?? "",
      size: backup.size ?? null,
      createdAt: backup.createdAt ?? "",
    })),
    retentionDays: body.meta?.backupRetentionDays ?? null,
    hasMore: body.pagination?.hasMore ?? false,
  };
}

export function normalizePitrWindow(
  body: RawDatabasePitrBody,
): DatabasePitrRecord {
  const window = body.data?.window;
  return {
    availableOnPlan:
      typeof body.meta?.availableOnPlan === "boolean"
        ? body.meta.availableOnPlan
        : null,
    window:
      window?.oldest && window.newest
        ? { oldest: window.oldest, newest: window.newest }
        : null,
  };
}

export function normalizeRotatedConnection(
  connection: RawDatabaseConnectionRecord,
): DatabaseConnectionRotateRecord {
  const connectionString = extractConnectionString(connection);
  if (!connectionString) {
    throw new CliStructuredError(
      "POSTGRES.CONNECTION_STRING_MISSING",
      "Rotated connection did not return a connection string",
      {
        why: "Rotated connection strings are one-time-view secrets, but the Management API did not include one in this rotate response.",
        nextActions: [
          userChoice(
            "Re-run the rotation, or create a replacement connection and store the returned URL immediately.",
          ),
        ],
      },
    );
  }

  const database =
    connection.database?.id && connection.database?.name
      ? { id: connection.database.id, name: connection.database.name }
      : null;

  return {
    connection: normalizeConnection(
      connection,
      connection.database?.id ?? connection.databaseId ?? "",
    ),
    database,
    connectionString,
    directConnectionString: extractDirectConnectionString(
      connection,
      connectionString,
    ),
  };
}

export function backupsUnsupportedError(
  databaseId: string,
  response: Response | undefined,
  error: ApiErrorBody | undefined,
): CliStructuredError {
  const { meta } = apiFailure(response?.status ?? 0, apiErrorDetail(error));
  return new CliStructuredError(
    "POSTGRES.BACKUPS_UNSUPPORTED",
    "Backups are not available for this database",
    {
      why:
        apiErrorDetail(error).message ??
        `The platform does not manage backups for database "${databaseId}", for example because it is a remote/BYO database.`,
      ...(meta === undefined ? {} : { meta }),
      nextActions: [
        userChoice(
          "Use your own backup tooling for externally managed databases.",
        ),
      ],
    },
  );
}

export function restoreBackupNotFoundError(
  options: { backupId: string; sourceDatabaseId: string },
  response: Response | undefined,
  error: ApiErrorBody | undefined,
): CliStructuredError {
  const { meta } = apiFailure(response?.status ?? 0, apiErrorDetail(error));
  const listCommand = `${CLI_NAME} postgres backup list ${options.sourceDatabaseId}`;
  return new CliStructuredError(
    "POSTGRES.BACKUP_NOT_FOUND",
    "Database backup not found",
    {
      why:
        apiErrorDetail(error).message ??
        `No backup matched "${options.backupId}" for database "${options.sourceDatabaseId}".`,
      ...(meta === undefined ? {} : { meta }),
      nextActions: [
        userChoice(`Pass a backup id from ${listCommand}.`),
        runCommand(listCommand),
      ],
    },
  );
}

export function restoreConflictError(
  targetDatabaseId: string,
  response: Response | undefined,
  error: ApiErrorBody | undefined,
): CliStructuredError {
  const { meta } = apiFailure(response?.status ?? 0, apiErrorDetail(error));
  return new CliStructuredError(
    "POSTGRES.RESTORE_CONFLICT",
    "Database cannot be restored right now",
    {
      why:
        apiErrorDetail(error).message ??
        `Database "${targetDatabaseId}" is provisioning or already recovering.`,
      ...(meta === undefined ? {} : { meta }),
      nextActions: [
        userChoice(
          "Wait for the database to become ready, then retry the restore.",
        ),
        runCommand(`${CLI_NAME} postgres show ${targetDatabaseId}`),
      ],
    },
  );
}

/** A 401 or 403 is the API refusing the caller, not a database problem. */
function isRejectedCaller(status: number): boolean {
  return status === 401 || status === 403;
}

function apiErrorWhy(
  status: number,
  failure: ApiFailure,
  message: string | undefined,
): string {
  if (!isRejectedCaller(status)) {
    return failure.why;
  }
  const rejection = `The Management API rejected the request as ${status === 401 ? "unauthorized" : "forbidden"}.`;
  return message ? `${rejection} ${message}` : rejection;
}

function apiErrorActions(
  status: number,
  hint: string | undefined,
): NextAction[] {
  if (!isRejectedCaller(status)) {
    return [userChoice(hint ?? VERBOSE_LOG_FIX)];
  }
  return [
    userChoice(
      hint ??
        `Sign in again with ${CLI_NAME} auth login, then retry the command.`,
    ),
    runCommand(`${CLI_NAME} auth login`),
  ];
}

/**
 * Every database Management API failure that is not a plan limit lands
 * on the one registered code. The response's own error code is data, not
 * an identity: it travels in `meta.apiCode` beside `meta.status` so a
 * consumer can still branch on it without the CLI minting a code it
 * never registered.
 */
export async function databaseApiError(options: {
  client: ManagementApiClient;
  workspaceId?: string;
  summary: string;
  response: Response | undefined;
  error: ApiErrorBody | undefined;
  signal?: AbortSignal;
}): Promise<CliStructuredError> {
  if (isPlanLimitApiError(options.error)) {
    return planLimitReachedError(options);
  }

  const status = options.response?.status ?? 0;
  const failure = apiFailure(status, apiErrorDetail(options.error));

  return new CliStructuredError("POSTGRES.API_ERROR", options.summary, {
    why: apiErrorWhy(status, failure, apiErrorDetail(options.error).message),
    ...(failure.meta === undefined ? {} : { meta: failure.meta }),
    nextActions: apiErrorActions(status, failure.hint),
  });
}

async function planLimitReachedError(options: {
  client: ManagementApiClient;
  workspaceId?: string;
  signal?: AbortSignal;
}): Promise<CliStructuredError> {
  const subscription = options.workspaceId
    ? await readWorkspaceSubscription(
        options.client,
        options.workspaceId,
        options.signal,
      )
    : null;
  const planName = subscription?.planName || null;
  const usageBlocked = subscription?.usageBlocked ?? null;
  const upgradeUrl = subscription?.upgradeUrl || null;

  return new CliStructuredError(
    "POSTGRES.PLAN_LIMIT_REACHED",
    "Workspace plan limit reached",
    {
      why: "Database operations are blocked because this workspace has used the operations included in its plan. This is a workspace plan limit, not a Prisma outage.",
      meta: {
        workspaceId: options.workspaceId ?? null,
        blockedFeature: null,
        planName,
        usageBlocked,
        upgradeUrl,
      },
      nextActions: [
        {
          kind: "user-choice",
          label: "Upgrade the workspace plan",
          reason: upgradeUrl
            ? `Upgrade at ${upgradeUrl}${planName ? ` (current plan: ${planName})` : ""}.`
            : "Open Prisma Console and upgrade the affected workspace plan.",
        },
      ],
    },
  );
}

/** The answer to a request that did its work, and then could not put the
 *  Service's new version live. */
type DeploymentFailedBody =
  paths["/v1/connections/{id}"]["delete"]["responses"][409]["content"]["application/json"];

function isDeploymentFailedBody(
  body: ApiErrorBody | undefined,
): body is DeploymentFailedBody {
  return apiErrorDetail(body).code === "deployment-failed";
}

function failedRedeploy(
  status: number,
  body: DeploymentFailedBody,
): FailedRedeploy {
  return {
    ...(body.error.deploymentId ? { versionId: body.error.deploymentId } : {}),
    meta: apiFailure(status, body.error).meta,
  };
}

function isPlanLimitApiError(error: ApiErrorBody | undefined): boolean {
  return apiErrorDetail(error).code === "planLimitReached";
}

async function readWorkspaceSubscription(
  client: ManagementApiClient,
  workspaceId: string,
  signal?: AbortSignal,
): Promise<WorkspaceSubscriptionDetails | null> {
  signal?.throwIfAborted();
  const timeoutController = new AbortController();
  const timeout = setTimeout(
    () => timeoutController.abort(),
    SUBSCRIPTION_LOOKUP_TIMEOUT_MS,
  );
  const requestSignal = signal
    ? AbortSignal.any([signal, timeoutController.signal])
    : timeoutController.signal;

  try {
    const result = await client.GET("/v1/workspaces/{id}/subscription", {
      params: { path: { id: workspaceId } },
      signal: requestSignal,
    });
    signal?.throwIfAborted();
    if (result.error) {
      return null;
    }
    return result.data?.data ?? null;
  } catch {
    signal?.throwIfAborted();
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
