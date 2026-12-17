/** The `postgres pitr show` command. */
import { type Block, defineCommand, noDataLines } from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import { serializePitrShow } from "../../presenters/database";
import { outputSchemaFor } from "../../result-schemas";
import type { DatabasePitrShowResult } from "../../types/database";
import {
  branchFlag,
  databasePositional,
  projectFlag,
  resolvePostgresDatabase,
} from "./context";

/** Why the database has no window to restore to. */
function noWindowReason(availableOnPlan: boolean | null): string {
  return availableOnPlan === false
    ? "This workspace's plan does not include point-in-time recovery."
    : "The database has no time to restore to yet. If it supports point-in-time recovery, the window opens once its first backup completes; some older databases do not support it.";
}

export const postgresPitrShowCommand = defineCommand({
  outputSchema: outputSchemaFor("postgres pitr show"),
  args: {
    positionals: { database: databasePositional },
    flags: { project: projectFlag, branch: branchFlag },
  },
  help: {
    summary:
      "Show the oldest and newest time a database's data can be restored to",
    description:
      "Restore to any time in this window with 'postgres pitr restore'. The newest time is about 10 minutes ago. The window opens once the platform has taken the database's first backup; some older databases do not support it. stdout gets the oldest and newest time, separated by a tab.",
    examples: ["postgres pitr show db_123"],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const { provider, projectId, projectName, database } =
      await resolvePostgresDatabase(
        ctx,
        args.flags,
        args.positionals.database,
        "postgres pitr show",
      );
    const { availableOnPlan, window } = await provider.getPitrWindow(
      database.id,
      { signal: ctx.signal },
    );

    const result: DatabasePitrShowResult = {
      projectId,
      projectName,
      database,
      availableOnPlan,
      window,
    };
    return ok(
      ctx.present(
        { data: result },
        {
          human: (): Block[] => [
            {
              kind: "summary",
              status: "info",
              text: window
                ? "The database's data can be restored to any time in this window."
                : noWindowReason(availableOnPlan),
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
            ? () => [[window.oldest, window.newest]]
            : noDataLines(
                "A database with no point-in-time recovery window has no times to print.",
              ),
          json: () => serializePitrShow(result),
          next: () => {
            if (!window) return [];
            const command = `${CLI_NAME} postgres pitr restore ${database.id} --to ${window.newest} --name <name>`;
            return [{ kind: "run-command", label: command, command }];
          },
        },
      ),
    );
  },
});
