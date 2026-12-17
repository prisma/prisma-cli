/** The `postgres pitr restore` command. */
import { defineCommand, flag } from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import { ensureProjectId } from "../../controllers/database";
import { serializePitrRestore } from "../../presenters/database";
import { outputSchemaFor } from "../../result-schemas";
import type { DatabasePitrRestoreResult } from "../../types/database";
import {
  branchFlag,
  databasePositional,
  projectFlag,
  resolvePostgresDatabase,
} from "./context";
import { postgresTargetLabel, secretBlocks } from "./presentation";

/** The time zone at the end of an ISO 8601 time: Z, or an offset such as
 *  +01:00. */
const TIME_ZONE_SUFFIX = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/** The --to time in UTC, or null when it is not a time with a time zone.
 *  A time without one would be read in this machine's time zone, which
 *  may not be the one the user means. */
function parseTargetTime(value: string): string | null {
  const time = Date.parse(value);
  return TIME_ZONE_SUFFIX.test(value) && !Number.isNaN(time)
    ? new Date(time).toISOString()
    : null;
}

export const postgresPitrRestoreCommand = defineCommand({
  outputSchema: outputSchemaFor("postgres pitr restore"),
  args: {
    positionals: { database: databasePositional },
    flags: {
      to: flag.string({
        brief:
          "Time to restore the data to, with a time zone, such as 2026-11-30T12:00:00Z; 'postgres pitr show' lists the times you can choose",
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
    const to = args.flags.to?.trim() ?? "";
    const targetTime = parseTargetTime(to);
    if (targetTime === null) {
      const show = `${CLI_NAME} postgres pitr show ${databaseRef}`;
      throw new CliStructuredError(
        "POSTGRES.USAGE_ERROR",
        "Restore time required",
        {
          why: `A restore needs --to with a date, a time, and a time zone, such as 2026-11-30T12:00:00Z${to ? `; "${to}" is not one` : ""}.`,
          nextActions: [
            {
              kind: "user-choice",
              label: `Pass --to with a time from ${show}.`,
            },
            { kind: "run-command", label: show, command: show },
          ],
        },
      );
    }

    const name = args.flags.name?.trim();
    if (!name) {
      const command = `${CLI_NAME} postgres pitr restore ${databaseRef} --to ${targetTime} --name <name>`;
      throw new CliStructuredError(
        "POSTGRES.USAGE_ERROR",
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
    const created = await provider.createDatabase({
      projectId,
      name,
      // Without a Branch, the API puts the new database on the project's
      // default Branch, not the source's. A database read by id carries
      // its Branch's id but not its git name.
      ...(database.branchId !== null
        ? { branchId: database.branchId }
        : { branchName: branchName ?? database.branchName ?? undefined }),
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
