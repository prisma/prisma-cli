/**
 * The database side of `studio`: one driver per provider, wrapped in
 * @prisma/studio-core's executor for it. It imports @prisma/studio-core,
 * whose build imports React, and loads each driver only for its own
 * provider, so command.ts loads this module only when the command runs.
 */
import { existsSync } from "node:fs";
import type { CliStructuredError } from "@prisma/cli-engine/protocol";
import type { Executor, Query } from "@prisma/studio-core/data";
import { Result } from "better-result";
import { redactIn, type StudioConnection } from "./connection";
import { connectionFailedError } from "./errors";

export interface StudioDatabase {
  readonly executor: Executor;
  readonly close: () => Promise<void>;
}

/**
 * Opens the database and proves the connection with one query, so a
 * wrong connection string fails the command before any server starts.
 */
export async function openDatabase(
  connection: StudioConnection,
): Promise<Result<StudioDatabase, CliStructuredError>> {
  const opened = await Result.tryPromise(() =>
    OPENERS[connection.provider](connection.target),
  );
  if (opened.isErr()) {
    return Result.err(failed(connection, opened.error.cause));
  }
  const database = opened.value;
  const probe = await database.executor.execute(PROBE);
  if (probe[0]) {
    await database.close().catch(() => {});
    return Result.err(failed(connection, probe[0]));
  }
  return Result.ok(database);
}

const PROBE: Query = { sql: "select 1", parameters: [] };

const OPENERS: Readonly<
  Record<
    StudioConnection["provider"],
    (target: string) => Promise<StudioDatabase>
  >
> = {
  postgres: openPostgres,
  mysql: openMySQL,
  sqlite: openSQLite,
};

async function openPostgres(url: string): Promise<StudioDatabase> {
  const [{ default: postgres }, postgresjs] = await Promise.all([
    import("postgres"),
    import("@prisma/studio-core/data/postgresjs"),
  ]);
  const { connectionString, options } =
    postgresjs.createPostgresJSConnectionConfig(url);
  const sql = postgres(connectionString, {
    ...options,
    max: 5,
    // postgres.js prints server notices with console.log by default,
    // which would land on stdout, where only command data belongs.
    onnotice: () => {},
    connection: { application_name: "prisma-studio" },
  });
  // The executor must wrap the client's type parsers before its first
  // query (see @prisma/studio-core's postgres-temporal-values notes).
  return {
    executor: postgresjs.createPostgresJSExecutor(sql),
    close: () => sql.end({ timeout: 5 }),
  };
}

async function openMySQL(url: string): Promise<StudioDatabase> {
  const [{ createPool }, { createMySQL2Executor }] = await Promise.all([
    import("mysql2/promise"),
    import("@prisma/studio-core/data/mysql2"),
  ]);
  const pool = createPool({
    uri: url,
    connectionLimit: 5,
    ...(isLoopbackWithoutKeyOption(url)
      ? { allowPublicKeyRetrieval: true }
      : {}),
  });
  return { executor: createMySQL2Executor(pool), close: () => pool.end() };
}

/**
 * MySQL 8's default sign-in needs the server's RSA key, which mysql2
 * refuses to fetch over a connection without TLS, since anyone on the
 * network path could swap it. A server on this machine has no network
 * path, so there Studio fetches it, as a local Docker MySQL needs; a
 * connection string that sets allowPublicKeyRetrieval keeps its value.
 */
function isLoopbackWithoutKeyOption(url: string): boolean {
  const { hostname, searchParams } = new URL(url);
  return (
    LOOPBACK_HOSTS.has(hostname) && !searchParams.has("allowPublicKeyRetrieval")
  );
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

async function openSQLite(path: string): Promise<StudioDatabase> {
  // Opening a path that does not exist would create an empty database.
  if (!existsSync(path)) {
    throw new Error(`No SQLite database file at ${path}.`);
  }
  const [{ DatabaseSync }, { createNodeSQLiteExecutor }] = await Promise.all([
    withoutSQLiteWarning(() => import("node:sqlite")),
    import("@prisma/studio-core/data/node-sqlite"),
  ]);
  const database = new DatabaseSync(path);
  return {
    executor: createNodeSQLiteExecutor(database),
    close: () => {
      database.close();
      return Promise.resolve();
    },
  };
}

/**
 * Node warns on stderr that node:sqlite is experimental the first time
 * it loads. Studio uses only its stable core, so that one warning is
 * dropped while the module loads; every other warning still prints.
 */
async function withoutSQLiteWarning<T>(load: () => Promise<T>): Promise<T> {
  const emitWarning = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: never[]) => {
    const text = typeof warning === "string" ? warning : warning.message;
    if (!text.startsWith("SQLite is an experimental feature")) {
      emitWarning.call(process, warning, ...rest);
    }
  }) as typeof process.emitWarning;
  try {
    return await load();
  } finally {
    process.emitWarning = emitWarning;
  }
}

function failed(
  connection: StudioConnection,
  cause: unknown,
): CliStructuredError {
  return connectionFailedError(
    connection.redacted,
    redactIn(errorMessage(cause), connection),
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof AggregateError && error.errors.length > 0) {
    return error.errors.map(errorMessage).join("; ");
  }
  if (error instanceof Error && error.message !== "") {
    return error.message;
  }
  return String(error);
}
