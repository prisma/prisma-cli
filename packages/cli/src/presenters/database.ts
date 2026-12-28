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
  DatabasePitrRestoreResult,
  DatabasePitrShowResult,
  DatabaseRestoreResult,
  DatabaseShowResult,
  DatabaseSummary,
  DatabaseUsageMetric,
  DatabaseUsageResult,
  ServiceConnectResult,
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
  /** The Service that uses the connection. Left out when none does. */
  service?: { id: string; name: string };
  /** With `service`: the Service's variables that hold the connection's
   *  URL, and whether that is the pooled URL. */
  variables?: { key: string; pooled: boolean }[];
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

export interface DatabaseListJson {
  context: { project: ProjectRef; branch?: { name: string } };
  items: DatabaseOutput[];
  count: number;
}

export interface DatabaseShowJson {
  project: ProjectRef;
  database: DatabaseOutput;
  connections: ConnectionOutput[];
}

/** A new database, or a new connection, with its one-time URLs. */
export interface DatabaseCreateJson {
  project: ProjectRef;
  database: DatabaseOutput;
  connection: ConnectionOutput;
  /** The database's credentials, as the URL a client connects with:
   *  through the connection pooler when the API gives a pooled URL.
   *  Shown once. */
  connectionString: string;
  /** The same credentials as a URL that skips the connection pooler, for
   *  tools that need their own session such as pg_dump and pg_restore.
   *  Left out when the API gives no separate direct URL. Shown once. */
  directConnectionString?: string;
}

/** `postgres connection create`. */
export interface ConnectionCreateJson {
  /** What the new connection is for: `service` when `--service` saved its
   *  URL on a Service, `url` when the command printed it. */
  target: "url" | "service";
  project: ProjectRef;
  database: DatabaseOutput;
  connection: ConnectionOutput;
  /** With `target: "url"`: the database's credentials, as the URL a client
   *  connects with. Shown once. */
  connectionString?: string;
  /** With `target: "url"`: the same credentials as a URL that skips the
   *  connection pooler. Left out when the API gives none. Shown once. */
  directConnectionString?: string;
  /** With `target: "service"`: `false` when the Service was already
   *  connected, and the command changed nothing. */
  changed?: boolean;
  /** With `target: "service"`: the Service named with `--service`. */
  service?: { id: string; name: string };
  /** With `target: "service"`: the variable that holds the URL. */
  variable?: { key: string };
  /** With `target: "service"`: whether that URL is the pooled one. */
  pooled?: boolean;
}

export interface DatabaseDeleteJson {
  project: ProjectRef;
  database: DatabaseRef;
}

export interface DatabaseUsageJson {
  project: ProjectRef;
  database: DatabaseOutput;
  /** The window the usage covers, when the API reports it. */
  period: { start?: string; end?: string };
  metrics: { operations: UsageMetricOutput; storage: UsageMetricOutput };
  generatedAt?: string;
}

export interface DatabaseRestoreJson {
  project: ProjectRef;
  database: DatabaseOutput;
  /** The database and backup the restore read. */
  restoredFrom: { database: { id: string }; backup: { id: string } };
}

/** `postgres pitr show`. */
export interface PitrShowJson {
  project: ProjectRef;
  database: DatabaseOutput;
  /** Point-in-time recovery (PITR): whether the plan includes it, left out
   *  when the API did not say, and the oldest and newest times the
   *  database's data can be restored to. A PITR restore creates a new
   *  database. `window` is left out until the first backup completes, or
   *  when the plan or the database has none. */
  pointInTimeRecovery: {
    availableOnPlan?: boolean;
    window?: { oldest: string; newest: string };
  };
}

/** `postgres pitr restore`: the new database and its one-time URLs, as
 *  `postgres create` reports them, and what the restore read. */
export interface PitrRestoreJson extends DatabaseCreateJson {
  /** The database the restore read, and the time, in UTC, its data was
   *  restored as of. */
  restoredFrom: { database: DatabaseRef; targetTime: string };
}

export interface ConnectionListJson {
  context: { project: ProjectRef; database: DatabaseRef };
  items: ConnectionOutput[];
  count: number;
}

export interface ConnectionRotateJson {
  connection: ConnectionOutput;
  /** Left out when the API did not name the database. */
  database?: DatabaseRef;
  /** The new credentials, as the URL a client connects with. Shown once. */
  connectionString: string;
  /** The same credentials as a URL that skips the connection pooler, for
   *  tools that need their own session such as pg_dump and pg_restore.
   *  Left out when the API gives no separate direct URL. Shown once. */
  directConnectionString?: string;
}

/** `postgres connection delete`. */
export interface ConnectionDeleteJson {
  /** `service` and `variables` say what used the connection. */
  connection: Pick<ConnectionOutput, "id" | "service" | "variables">;
}

export interface BackupListJson {
  context: { project: ProjectRef; database: DatabaseRef };
  items: BackupOutput[];
  count: number;
  /** How many days backups are kept, when the API reports it. */
  retentionDays?: number;
  hasMore: boolean;
  /** Point-in-time recovery (PITR), when the API reports it: whether the
   *  plan includes it, and the oldest and newest times the database's data
   *  can be restored to. A PITR restore creates a new database. `window` is
   *  left out until the first backup completes, or when the plan or the
   *  database has none. */
  pointInTimeRecovery?: {
    availableOnPlan: boolean;
    window?: { oldest: string; newest: string };
  };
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
    ...connectionServiceOutput(connection),
  };
}

export function connectionServiceOutput({
  service,
  variables,
}: DatabaseConnectionSummary): Pick<ConnectionOutput, "service" | "variables"> {
  return service === null ? {} : { service, variables };
}

function backupOutput(backup: DatabaseBackupSummary): BackupOutput {
  return { ...backup, size: present(backup.size) };
}

function usageMetric(metric: DatabaseUsageMetric): UsageMetricOutput {
  return { used: present(metric.used), unit: present(metric.unit) };
}

export function serializeDatabaseList(
  result: DatabaseListResult,
): DatabaseListJson {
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

export function serializeDatabaseShow(
  result: DatabaseShowResult,
): DatabaseShowJson {
  return {
    project: project(result),
    database: databaseOutput(result.database),
    connections: result.connections.map(connectionOutput),
  };
}

export function serializeDatabaseCreate(
  result: DatabaseCreateResult | DatabaseConnectionCreateResult,
): DatabaseCreateJson {
  return {
    project: project(result),
    database: databaseOutput(result.database),
    connection: connectionOutput(result.connection),
    connectionString: result.connectionString,
    directConnectionString: result.directConnectionString,
  };
}

export function serializeServiceConnect(
  result: ServiceConnectResult,
): ConnectionCreateJson {
  const { id, name, createdAt } = result.connection;
  return {
    target: "service",
    changed: result.changed,
    project: project(result),
    database: databaseOutput(result.database),
    connection: { id, name, createdAt: present(createdAt) },
    service: result.service,
    variable: { key: result.variable },
    pooled: result.pooled,
  };
}

/** A delete names what it deleted and where it was. */
export function serializeDatabaseDelete(
  result: DatabaseDeleteResult,
): DatabaseDeleteJson {
  return {
    project: project(result),
    database: databaseRef(result.database),
  };
}

export function serializeDatabaseUsage(
  result: DatabaseUsageResult,
): DatabaseUsageJson {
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

export function serializeDatabaseRestore(
  result: DatabaseRestoreResult,
): DatabaseRestoreJson {
  return {
    project: project(result),
    database: databaseOutput(result.database),
    restoredFrom: {
      database: { id: result.source.databaseId },
      backup: { id: result.source.backupId },
    },
  };
}

export function serializePitrShow(
  result: DatabasePitrShowResult,
): PitrShowJson {
  return {
    project: project(result),
    database: databaseOutput(result.database),
    pointInTimeRecovery: {
      availableOnPlan: present(result.availableOnPlan),
      window: present(result.window),
    },
  };
}

export function serializePitrRestore(
  result: DatabasePitrRestoreResult,
): PitrRestoreJson {
  return {
    ...serializeDatabaseCreate(result),
    restoredFrom: {
      database: result.source.database,
      targetTime: result.source.targetTime,
    },
  };
}

export function serializeDatabaseConnectionList(
  result: DatabaseConnectionListResult,
): ConnectionListJson {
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
): ConnectionRotateJson {
  return {
    connection: connectionOutput(result.connection),
    database: present(result.database),
    connectionString: result.connectionString,
    directConnectionString: result.directConnectionString,
  };
}

export function serializeDatabaseBackupList(
  result: DatabaseBackupListResult,
): BackupListJson {
  return {
    context: {
      project: project(result),
      database: databaseRef(result.database),
    },
    items: result.backups.map(backupOutput),
    count: result.backups.length,
    retentionDays: present(result.retentionDays),
    hasMore: result.hasMore,
    pointInTimeRecovery:
      result.pitr.availableOnPlan === null
        ? undefined
        : {
            availableOnPlan: result.pitr.availableOnPlan,
            window: present(result.pitr.window),
          },
  };
}
