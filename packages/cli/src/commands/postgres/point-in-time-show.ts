/** The `postgres point-in-time show` command. */
import { defineCommand, noDataLines } from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import type { DatabasePointInTimeResult } from "../../types/database";
import {
  branchFlag,
  databasePositional,
  projectFlag,
  resolvePostgresDatabase,
} from "./context";

export const postgresPointInTimeShowCommand = defineCommand({
  args: {
    positionals: { database: databasePositional },
    flags: { project: projectFlag, branch: branchFlag },
  },
  help: {
    summary: "Show the oldest and newest time a database can be restored to",
    description:
      "Restore to any time in this range with 'postgres point-in-time restore'. The range is empty until the platform has taken the database's first backup.",
    examples: ["postgres point-in-time show db_123"],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const { provider, projectId, projectName, database } =
      await resolvePostgresDatabase(
        ctx,
        args.flags,
        args.positionals.database,
        "postgres point-in-time show",
      );
    const { window, retentionDays } = await provider.getPointInTime(
      database.id,
      { signal: ctx.signal },
    );

    const result: DatabasePointInTimeResult = {
      projectId,
      projectName,
      database,
      window,
      retentionDays,
    };
    return ok(
      ctx.present(
        { data: result },
        {
          human: () => [
            {
              kind: "summary",
              status: "info",
              text: window
                ? "The database can be restored to any time in this range."
                : "The database has no time that can be restored yet.",
            },
            {
              kind: "fields",
              rows: [
                { label: "database", value: database.name },
                ...(window
                  ? [
                      { label: "oldest", value: window.oldest },
                      { label: "newest", value: window.newest },
                    ]
                  : []),
              ],
            },
          ],
          stdout: window
            ? () => [`${window.oldest}\t${window.newest}`]
            : noDataLines("The database has no time that can be restored yet."),
          json: () => result,
          next: () => {
            if (!window) {
              return [];
            }

            const command = `${CLI_NAME} postgres point-in-time restore ${database.id} --to ${window.newest} --name <name>`;
            return [{ kind: "run-command", label: command, command }];
          },
        },
      ),
    );
  },
});
