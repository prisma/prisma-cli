/** The `postgres point-in-time restore` command. */
import { defineCommand, flag } from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import { ensureProjectId } from "../../controllers/database";
import type { DatabasePointInTimeRestoreResult } from "../../types/database";
import {
  branchFlag,
  databasePositional,
  projectFlag,
  resolvePostgresDatabase,
} from "./context";
import { postgresTargetLabel, secretBlocks } from "./presentation";

const TIME_ZONE_SUFFIX = /(?:Z|[+-]\d{2}:?\d{2})$/i;

export const postgresPointInTimeRestoreCommand = defineCommand({
  args: {
    positionals: { database: databasePositional },
    flags: {
      to: flag.string({
        brief:
          "Time to restore to, with a time zone, such as 2026-11-30T12:00:00Z; list the range with 'postgres point-in-time show'",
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
      "Restore a database, as it was at a chosen time, into a new database",
    description:
      "Creates a new database from the source database's data at the given time and prints its connection URL exactly once; store it now, nothing prints it again. The source database keeps running and does not change. The new database is in the same project, Branch, and region as the source.",
    examples: [
      "postgres point-in-time restore db_123 --to 2026-11-30T12:00:00Z --name orders-restored",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const name = args.flags.name?.trim();
    const to = args.flags.to?.trim() ?? "";
    const hasTimeZone = TIME_ZONE_SUFFIX.test(to);
    const time = Date.parse(to);
    if (!name || !hasTimeZone || Number.isNaN(time)) {
      const command = `${CLI_NAME} postgres point-in-time show <database>`;
      throw new CliStructuredError(
        "POSTGRES.USAGE_ERROR",
        name ? "Restore time required" : "Database name required",
        {
          why: name
            ? "A restore needs --to with a date, a time, and a time zone, such as 2026-11-30T12:00:00Z."
            : "A restore creates a new database, which needs --name.",
          nextActions: [{ kind: "run-command", label: command, command }],
        },
      );
    }

    const { provider, projectId, projectName, branchName, database } =
      await resolvePostgresDatabase(
        ctx,
        args.flags,
        args.positionals.database,
        "postgres point-in-time restore",
      );
    const targetTime = new Date(time).toISOString();
    const created = await provider.createDatabase({
      projectId,
      name,
      branchName: branchName ?? database.branchName ?? undefined,
      region: database.region ?? undefined,
      pointInTime: { databaseId: database.id, targetTime },
      signal: ctx.signal,
    });

    const result: DatabasePointInTimeRestoreResult = {
      projectId,
      projectName,
      database: ensureProjectId(created.database, projectId),
      connection: created.connection,
      connectionString: created.connectionString,
      source: { databaseId: database.id, targetTime },
    };
    return ok(
      ctx.present(
        { data: result },
        {
          human: () =>
            secretBlocks(
              `Restoring ${database.name} at ${targetTime} to new database "${result.database.name}" in ${postgresTargetLabel(projectName, result.database.branchName)}.`,
              result.connectionString,
            ),
          stdout: () => [result.connectionString],
          json: () => result,
          next: () => {
            const command = `${CLI_NAME} postgres show ${result.database.id}`;
            return [{ kind: "run-command", label: command, command }];
          },
        },
      ),
    );
  },
});
