/** The `postgres connection create` command. */

import { defineCommand, flag } from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { defaultConnectionName } from "../../controllers/database";
import { serializeDatabaseCreate } from "../../presenters/database";
import { outputSchemaFor } from "../../result-schemas";
import type { DatabaseConnectionCreateResult } from "../../types/database";
import { connectService } from "./connect-service";
import { serviceRequiredError } from "./connect-service-errors";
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
      service: flag.string({
        brief:
          "Service to connect, by id, name or address; saves the URL on it and redeploys it",
        placeholder: "service",
      }),
      variable: flag.string({
        brief:
          "With --service: variable that holds the URL (default: DATABASE_URL)",
        placeholder: "NAME",
      }),
      pooled: flag.boolean({
        brief: "With --service: save the pooled URL instead of the direct one",
      }),
      name: flag.string({
        brief:
          "Connection name; use it to record which consumer holds the credential (default with --service: the Service's name)",
        placeholder: "name",
      }),
      project: projectFlag,
      branch: branchFlag,
    },
  },
  help: {
    summary:
      "Create a connection to a database, for a Service with --service or as a one-time URL",
    description:
      "Mints an additional credential for an existing database, shown exactly once. Give each consumer (an app, CI, a teammate) its own named connection, so its access can later be rotated or revoked without touching the others. stdout gets the pooled URL your app connects with; the human output on stderr and --json (directConnectionString) also give a direct URL that skips the pooler, for pg_dump and pg_restore. With --service, connects a Service to the database: saves the URL as a variable on the Service and redeploys it. The URL is not printed, and no file changes. The database must be on the Service's Branch or on no Branch. To disconnect, delete the connection with 'postgres connection delete'. For a new database, create it with 'postgres create <name>', then connect it with this command.",
    examples: [
      "postgres connection create db_123",
      "postgres connection create db_123 --name readonly",
      "postgres connection create orders-db --service web",
      "postgres connection create orders-db --service web --variable ORDERS_URL --pooled",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const { service, variable, pooled, project, branch } = args.flags;
    const request = {
      database: args.positionals.database,
      variable: variable ?? "DATABASE_URL",
      pooled,
      name: args.flags.name?.trim() || undefined,
      scope: { project, branch },
    };
    if (service !== undefined) {
      return connectService({ ...request, service }, ctx);
    }
    if (variable !== undefined || pooled) {
      throw serviceRequiredError(
        variable === undefined ? "pooled" : "variable",
        request,
      );
    }

    const { provider, projectId, projectName, database } =
      await resolvePostgresDatabase(
        ctx,
        args.flags,
        args.positionals.database,
        "postgres connection create",
      );
    const created = await provider.createConnection({
      databaseId: database.id,
      name: request.name ?? defaultConnectionName(),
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
          json: () => ({ target: "url", ...serializeDatabaseCreate(result) }),
          next: () => [],
        },
      ),
    );
  },
});
