/** The `postgres pitr restore` command. */
import { defineCommand, flag } from "@prisma/cli-engine";
import {
  CliStructuredError,
  type NextAction,
  ok,
} from "@prisma/cli-engine/protocol";
import { matchError, Result, TaggedError } from "better-result";
import { CLI_NAME } from "../../cli-name";
import { ensureProjectId } from "../../controllers/database";
import { serializePitrRestore } from "../../presenters/database";
import { outputSchemaFor } from "../../result-schemas";
import type {
  DatabasePitrRestoreResult,
  DatabaseSummary,
} from "../../types/database";
import {
  branchFlag,
  databasePositional,
  projectFlag,
  resolvePostgresDatabase,
} from "./context";
import { postgresTargetLabel, secretBlocks } from "./presentation";

/** An ISO 8601 date and time with a time zone: 2026-11-30T12:00:00Z, or
 *  an offset such as +01:00. Seconds and their fraction are optional. */
const ISO_TIME =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})[T ](?<hour>\d{2}):(?<minute>\d{2})(?::(?<second>\d{2})(?:\.(?<fraction>\d+))?)?(?:Z|(?<sign>[+-])(?<offsetHour>\d{2}):?(?<offsetMinute>\d{2}))$/i;

/** No --to was given. */
export class TargetTimeMissingError extends TaggedError(
  "TargetTimeMissingError",
)<{
  message: string;
}>() {
  constructor() {
    super({ message: "No restore time was given." });
  }
}

/** A --to that is not a date and time that exists with a time zone. */
export class TargetTimeInvalidError extends TaggedError(
  "TargetTimeInvalidError",
)<{
  message: string;
  value: string;
}>() {
  constructor(value: string) {
    super({
      message: `"${value}" is not an ISO 8601 date and time with a time zone.`,
      value,
    });
  }
}

/** A source database whose Branch the API does not report, looked up
 *  without --branch. */
class SourceBranchUnknownError extends TaggedError("SourceBranchUnknownError")<{
  message: string;
  databaseName: string;
}>() {
  constructor(databaseName: string) {
    super({
      message: `The API reports no Branch for database "${databaseName}".`,
      databaseName,
    });
  }
}

/**
 * The --to time in UTC. A time without a time zone is refused: it would be
 * read in this machine's, which may not be the one the user means.
 * Date.parse is not used: it rolls a day that does not exist into the next
 * month, so a mistyped 2026-11-31 would restore to 1 December.
 */
export function parseTargetTime(
  value: string,
): Result<string, TargetTimeMissingError | TargetTimeInvalidError> {
  if (value === "") {
    return Result.err(new TargetTimeMissingError());
  }
  const groups = ISO_TIME.exec(value)?.groups;
  if (groups === undefined) {
    return Result.err(new TargetTimeInvalidError(value));
  }
  const field = (name: string): number => Number(groups[name] ?? 0);
  const milliseconds = Number(
    (groups.fraction ?? "").padEnd(3, "0").slice(0, 3),
  );
  const written = new Date(
    Date.UTC(
      field("year"),
      field("month") - 1,
      field("day"),
      field("hour"),
      field("minute"),
      field("second"),
      milliseconds,
    ),
  );
  // Date.UTC carries a field that is out of range into the next one, so
  // a time that does not exist comes back with different fields.
  const exists =
    written.getUTCFullYear() === field("year") &&
    written.getUTCMonth() === field("month") - 1 &&
    written.getUTCDate() === field("day") &&
    written.getUTCHours() === field("hour") &&
    written.getUTCMinutes() === field("minute") &&
    written.getUTCSeconds() === field("second");
  if (!exists || field("offsetHour") > 23 || field("offsetMinute") > 59) {
    return Result.err(new TargetTimeInvalidError(value));
  }
  const offsetMinutes =
    (groups.sign === "-" ? -1 : 1) *
    (field("offsetHour") * 60 + field("offsetMinute"));
  return Result.ok(
    new Date(written.getTime() - offsetMinutes * 60_000).toISOString(),
  );
}

/**
 * The source's Branch, which the new database goes on. A database read by
 * id carries its Branch's id but not its git name. The fallbacks are the
 * git name the database was looked up on, then any Branch name the API
 * gave. A source on no known Branch is refused: the API would put the new
 * database on the project's default Branch, which serves production.
 */
function sourceBranch(
  database: DatabaseSummary,
  lookupBranch: string | undefined,
): Result<
  { branchId: string } | { branchName: string },
  SourceBranchUnknownError
> {
  if (database.branchId !== null) {
    return Result.ok({ branchId: database.branchId });
  }
  if (lookupBranch !== undefined) {
    return Result.ok({ branchName: lookupBranch });
  }
  if (database.branchName !== null) {
    return Result.ok({ branchName: database.branchName });
  }
  return Result.err(new SourceBranchUnknownError(database.name));
}

function pickTimeActions(show: string): NextAction[] {
  return [
    { kind: "user-choice", label: `Pass --to with a time from ${show}.` },
    { kind: "run-command", label: show, command: show },
  ];
}

/** The CLI error for a restore refused before anything is created. */
function restoreRefusal(
  error:
    | TargetTimeMissingError
    | TargetTimeInvalidError
    | SourceBranchUnknownError,
  databaseRef: string,
): CliStructuredError {
  return matchError(error, {
    TargetTimeMissingError: () => {
      const show = `${CLI_NAME} postgres pitr show ${databaseRef}`;
      return new CliStructuredError(
        "POSTGRES.RESTORE_TIME_REQUIRED",
        "Restore time required",
        {
          why: "A restore needs --to: a valid ISO 8601 date and time with a time zone, such as 2026-11-30T12:00:00Z.",
          nextActions: pickTimeActions(show),
        },
      );
    },
    TargetTimeInvalidError: (error) => {
      const show = `${CLI_NAME} postgres pitr show ${databaseRef}`;
      return new CliStructuredError(
        "POSTGRES.RESTORE_TIME_INVALID",
        "Invalid restore time",
        {
          why: `A restore needs --to: a valid ISO 8601 date and time with a time zone, such as 2026-11-30T12:00:00Z. "${error.value}" is not one.`,
          nextActions: pickTimeActions(show),
        },
      );
    },
    SourceBranchUnknownError: (error) =>
      new CliStructuredError(
        "POSTGRES.RESTORE_BRANCH_UNKNOWN",
        "The source database's Branch is unknown",
        {
          why: `A point-in-time restore puts the new database on the source database's Branch. The API reports no Branch for database "${error.databaseName}". Without one, the new database would go to the project's default Branch, which serves production.`,
          nextActions: [
            {
              kind: "user-choice",
              label:
                'Restore it from the database\'s "Point in time" page in the Console.',
            },
          ],
        },
      ),
  });
}

export const postgresPitrRestoreCommand = defineCommand({
  outputSchema: outputSchemaFor("postgres pitr restore"),
  args: {
    positionals: { database: databasePositional },
    flags: {
      to: flag.string({
        brief:
          "Time to restore the data to: an ISO 8601 date and time with a time zone, such as 2026-11-30T12:00:00Z; 'postgres pitr show' lists the times you can choose",
        placeholder: "time",
      }),
      name: flag.string({
        brief: "Name of the new database",
        placeholder: "name",
      }),
      project: projectFlag,
      branch: branchFlag,
    },
  },
  help: {
    summary:
      "Restore a database's data, as it was at a chosen time, into a new database",
    description:
      "Creates a new database from the source database's data as it was at the --to time, and prints the new database's connection URL exactly once; store it now, nothing prints it again. The source database keeps running and does not change. The new database is in the source's project, Branch, and region. The restore continues after this command returns; 'postgres show' reports the new database's status. stdout gets the pooled URL your app connects with; the human output on stderr and --json (directConnectionString) also give a direct URL that skips the pooler, for pg_dump and pg_restore.",
    examples: [
      "postgres pitr restore db_123 --to 2026-11-30T12:00:00Z --name orders-restored",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const databaseRef = args.positionals.database.trim() || "<database>";
    const parsedTime = parseTargetTime(args.flags.to?.trim() ?? "");
    if (parsedTime.isErr()) {
      throw restoreRefusal(parsedTime.error, databaseRef);
    }
    const targetTime = parsedTime.value;

    const name = args.flags.name?.trim();
    if (!name) {
      const command = `${CLI_NAME} postgres pitr restore ${databaseRef} --to ${targetTime} --name <name>`;
      throw new CliStructuredError(
        "POSTGRES.NAME_REQUIRED",
        "Name for the new database required",
        {
          why: "A restore creates a new database, which needs --name.",
          nextActions: [{ kind: "run-command", label: command, command }],
        },
      );
    }

    const { provider, projectId, projectName, branchName, database } =
      await resolvePostgresDatabase(
        ctx,
        args.flags,
        args.positionals.database,
        "postgres pitr restore",
      );
    const branch = sourceBranch(database, branchName);
    if (branch.isErr()) {
      throw restoreRefusal(branch.error, databaseRef);
    }
    const created = await provider.createDatabase({
      projectId,
      name,
      ...branch.value,
      region: database.region ?? undefined,
      pointInTime: { databaseId: database.id, targetTime },
      signal: ctx.signal,
    });

    const result: DatabasePitrRestoreResult = {
      projectId,
      projectName,
      database: ensureProjectId(created.database, projectId),
      connection: created.connection,
      connectionString: created.connectionString,
      directConnectionString: created.directConnectionString,
      source: {
        database: { id: database.id, name: database.name },
        targetTime,
      },
    };
    return ok(
      ctx.present(
        { data: result },
        {
          human: () =>
            secretBlocks(
              `Restoring "${database.name}" as of ${targetTime} into new database "${result.database.name}" in ${postgresTargetLabel(projectName, result.database.branchName)}.`,
              result,
            ),
          stdout: () => [[result.connectionString]],
          json: () => serializePitrRestore(result),
          next: () => {
            const command = `${CLI_NAME} postgres show ${result.database.id}`;
            return [{ kind: "run-command", label: command, command }];
          },
        },
      ),
    );
  },
});
