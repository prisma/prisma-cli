/** The `postgres connection create` command. */

import { defineCommand, flag } from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { defaultConnectionName } from "../../controllers/database";
import { serializeDatabaseCreate } from "../../presenters/database";
import { outputSchemaFor } from "../../result-schemas";
import type { DatabaseConnectionCreateResult } from "../../types/database";
import {
  branchFlag,
  databasePositional,
  projectFlag,
  resolvePostgresDatabase,
} from "./context";
import { postgresTargetLabel, secretBlocks } from "./presentation";

export const postgresConnectionCreateCommand = defineCommand({
  outputSchema: outputSchemaFor("postgres connection create"),
  args: {
    positionals: { database: databasePositional },
    flags: {
      name: flag.string({
        brief:
          "Connection name; use it to record which consumer holds the credential",
        placeholder: "name",
      }),
      project: projectFlag,
      branch: branchFlag,
    },
  },
  help: {
    summary:
      "Create an additional connection URL for a database; printed exactly once",
    description:
      "Mints an additional credential for an existing database, shown exactly once. Give each consumer (an app, CI, a teammate) its own named connection, so its access can later be rotated or revoked without touching the others. stdout gets the pooled URL your app connects with; the human output on stderr and --json (directConnectionString) also give a direct URL that skips the pooler, for pg_dump and pg_restore.",
    examples: [
      "postgres connection create db_123",
      "postgres connection create db_123 --name readonly",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const { provider, projectId, projectName, database } =
      await resolvePostgresDatabase(
        ctx,
        args.flags,
        args.positionals.database,
        "postgres connection create",
      );
    const created = await provider.createConnection({
      databaseId: database.id,
      name: args.flags.name?.trim() || defaultConnectionName(),
      signal: ctx.signal,
    });

    const result: DatabaseConnectionCreateResult = {
      projectId,
      projectName,
      database,
      connection: created.connection,
      connectionString: created.connectionString,
      directConnectionString: created.directConnectionString,
    };
    return ok(
      ctx.present(
        { data: result },
        {
          human: () =>
            secretBlocks(
              `Added a connection to "${database.name}" in ${postgresTargetLabel(projectName, database.branchName)}.`,
              result,
            ),
          stdout: () => [[result.connectionString]],
          json: () => serializeDatabaseCreate(result),
          next: () => [],
        },
      ),
    );
  },
});
