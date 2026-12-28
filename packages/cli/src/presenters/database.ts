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

/** `postgres create` and `postgres connection create`. */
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

/** `postgres create`. */
export interface PostgresCreateJson {
  /** What the command changed: `platform` when it created the database,
   *  `config` when `--service` added it to prisma.config.ts. */
  target: "platform" | "config";
  /** With `target: "platform"`. */
  project?: ProjectRef;
  database: Omit<DatabaseOutput, "id"> & {
    /** With `target: "platform"`. */
    id?: string;
    /** With `target: "config"`: the database's address after a deploy, such as `shop.appDb`. */
    address?: string;
  };
  /** With `target: "platform"`. */
  connection?: ConnectionOutput;
  /** With `target: "platform"`: the database's credentials, as the URL a
   *  client connects with. Shown once. */
  connectionString?: string;
  /** With `target: "platform"`: the same credentials as a URL that skips
   *  the connection pooler. Left out when the API gives none. Shown once. */
  directConnectionString?: string;
  /** With `target: "config"`: whether the command changed a file. */
  changed?: boolean;
  /** With `target: "config"`: the Service named with `--service`. */
  service?: { name: string };
  /** With `target: "config"`: the variables that hold the database's URLs. */
  variables?: { key: string }[];
  /** With `target: "config"`: the command that runs migrations on every
   *  deploy. Left out when the entry has none, or when code works it out. */
  migrate?: string;
  /** With `target: "config"`: the files written, relative to the working directory. */
  filesWritten?: string[];
  /** With `target: "config"`: the packages added to devDependencies. Left
   *  out when none was needed. */
  packagesInstalled?: { status: "installed"; devDeps: string[] };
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
  connection: { id: string };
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
  };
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
