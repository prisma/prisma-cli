/**
 * The database side of `studio`. It imports postgres.js and
 * @prisma/studio-core, whose build imports React, so command.ts loads
 * this module only when the command runs.
 */
import type { CliStructuredError } from "@prisma/cli-engine/protocol";
import type { Executor } from "@prisma/studio-core/data";
import {
  createPostgresJSConnectionConfig,
  createPostgresJSExecutor,
} from "@prisma/studio-core/data/postgresjs";
import { Result } from "better-result";
import postgres from "postgres";
import { redactConnection, redactIn } from "./connection";
import { connectionFailedError } from "./errors";

export interface StudioDatabase {
  readonly executor: Executor;
  readonly close: () => Promise<void>;
}

/**
 * Opens a postgres.js pool on the connection string and proves it with
 * one query, so a wrong URL fails the command before any server starts.
 */
export async function openDatabase(
  connection: string,
): Promise<Result<StudioDatabase, CliStructuredError>> {
  const config = Result.try(() => createPostgresJSConnectionConfig(connection));
  if (config.isErr()) {
    return Result.err(
      connectionFailedError(
        redactConnection(connection),
        redactIn(errorMessage(config.error.cause), connection),
      ),
    );
  }
  const { connectionString, options } = config.value;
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
  const executor = createPostgresJSExecutor(sql);
  const close = async () => {
    await sql.end({ timeout: 5 });
  };

  const probe = await Result.tryPromise(() => sql`select 1`);
  if (probe.isErr()) {
    await close().catch(() => {});
    return Result.err(
      connectionFailedError(
        redactConnection(connection),
        redactIn(errorMessage(probe.error.cause), connection),
      ),
    );
  }
  return Result.ok({ executor, close });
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
