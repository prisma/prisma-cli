/**
 * What the `postgres` commands print under `--json`. The commands work
 * with the summaries in types/database.ts; these are the shapes a script
 * reads, named as docs/reference/output-names.md lists them, with an
 * absent value left out.
 */
import type {
  DatabaseBackupListResult,
  DatabaseBackupSummary,
  DatabaseConnectionCreateResult,
  DatabaseConnectionListResult,
  DatabaseConnectionRotateResult,
  DatabaseConnectionSummary,
  DatabaseCreateResult,
  DatabaseDeleteResult,
  DatabaseListResult,
  DatabaseRestoreResult,
  DatabaseShowResult,
  DatabaseSummary,
  DatabaseUsageMetric,
  DatabaseUsageResult,
} from "../types/database";
import type { ProjectRef } from "../types/project";

export interface DatabaseOutput {
  id: string;
  name: string;
  /** The branch the database belongs to. */
  branch?: { id?: string; name?: string };
  region?: string;
  /** The Management API's status, such as `ready` or `provisioning`. The
   *  API owns the set: a reader must expect new values. */
  status?: string;
  /** Whether this is the project's default database. */
  isDefault?: boolean;
  createdAt?: string;
}

export interface ConnectionOutput {
  id: string;
  name: string;
  createdAt?: string;
}

export interface DatabaseRef {
  id: string;
  name: string;
}

export interface BackupOutput {
  id: string;
  /** The Management API's backup type. A reader must expect new values. */
  backupType: string;
  /** The Management API's backup status. A reader must expect new values. */
  status: string;
  /** Bytes, when the API reports it. */
  size?: number;
  createdAt: string;
}

export interface UsageMetricOutput {
  /** Left out when the API did not report the metric. Zero is a real
   *  measurement. */
  used?: number;
  unit?: string;
}

function present<T>(value: T | null | undefined): T | undefined {
  return value ?? undefined;
}

function project(result: {
  projectId: string;
  projectName: string;
}): ProjectRef {
  return { id: result.projectId, name: result.projectName };
}

function databaseRef(database: DatabaseSummary): DatabaseRef {
  return { id: database.id, name: database.name };
}

export function databaseOutput(database: DatabaseSummary): DatabaseOutput {
  const branch =
    database.branchId === null && database.branchName === null
      ? undefined
      : {
          id: present(database.branchId),
          name: present(database.branchName),
        };
  return {
    id: database.id,
    name: database.name,
    branch,
    region: present(database.region),
    status: present(database.status),
    isDefault: present(database.isDefault),
    createdAt: present(database.createdAt),
  };
}

export function connectionOutput(
  connection: DatabaseConnectionSummary,
): ConnectionOutput {
  return {
    id: connection.id,
    name: connection.name,
    createdAt: present(connection.createdAt),
  };
}

function backupOutput(backup: DatabaseBackupSummary): BackupOutput {
  return { ...backup, size: present(backup.size) };
}

function usageMetric(metric: DatabaseUsageMetric): UsageMetricOutput {
  return { used: present(metric.used), unit: present(metric.unit) };
}

export function serializeDatabaseList(result: DatabaseListResult) {
  return {
    context: {
      project: project(result),
      branch:
        result.branchName === null ? undefined : { name: result.branchName },
    },
    items: result.databases.map(databaseOutput),
    count: result.databases.length,
  };
}

export function serializeDatabaseShow(result: DatabaseShowResult) {
  return {
    project: project(result),
    database: databaseOutput(result.database),
    connections: result.connections.map(connectionOutput),
  };
}

export function serializeDatabaseCreate(
  result: DatabaseCreateResult | DatabaseConnectionCreateResult,
) {
  return {
    project: project(result),
    database: databaseOutput(result.database),
    connection: connectionOutput(result.connection),
    connectionString: result.connectionString,
    directConnectionString: result.directConnectionString,
  };
}

/** A delete names what it deleted and where it was. */
export function serializeDatabaseDelete(result: DatabaseDeleteResult) {
  return {
    project: project(result),
    database: databaseRef(result.database),
  };
}

export function serializeDatabaseUsage(result: DatabaseUsageResult) {
  return {
    project: project(result),
    database: databaseOutput(result.database),
    period: {
      start: present(result.period.start),
      end: present(result.period.end),
    },
    metrics: {
      operations: usageMetric(result.metrics.operations),
      storage: usageMetric(result.metrics.storage),
    },
    generatedAt: present(result.generatedAt),
  };
}

export function serializeDatabaseRestore(result: DatabaseRestoreResult) {
  return {
    project: project(result),
    database: databaseOutput(result.database),
    restoredFrom: {
      database: { id: result.source.databaseId },
      backup: { id: result.source.backupId },
    },
  };
}

export function serializeDatabaseConnectionList(
  result: DatabaseConnectionListResult,
) {
  return {
    context: {
      project: project(result),
      database: databaseRef(result.database),
    },
    items: result.connections.map(connectionOutput),
    count: result.connections.length,
  };
}

export function serializeDatabaseConnectionRotate(
  result: DatabaseConnectionRotateResult,
) {
  return {
    connection: connectionOutput(result.connection),
    database: present(result.database),
    connectionString: result.connectionString,
    directConnectionString: result.directConnectionString,
  };
}

export function serializeDatabaseBackupList(result: DatabaseBackupListResult) {
  return {
    context: {
      project: project(result),
      database: databaseRef(result.database),
    },
    items: result.backups.map(backupOutput),
    count: result.backups.length,
    retentionDays: present(result.retentionDays),
    hasMore: result.hasMore,
  };
}
