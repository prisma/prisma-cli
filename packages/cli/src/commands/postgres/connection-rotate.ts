/** The `postgres connection rotate` command. */

import { defineCommand, positional } from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import { serializeDatabaseConnectionRotate } from "../../presenters/database";
import { outputSchemaFor } from "../../result-schemas";
import type { DatabaseConnectionRotateResult } from "../../types/database";
import { connectionInUseError } from "./connect-service-errors";
import { resolvePostgresProviderOnly } from "./context";
import { secretBlocks } from "./presentation";

const CONSENT_QUESTION =
  "Rotating revokes the previous credentials and breaks clients still using them, so it requires the exact connection id.";

export const postgresConnectionRotateCommand = defineCommand({
  outputSchema: outputSchemaFor("postgres connection rotate"),
  args: {
    positionals: {
      connection: positional.string({
        brief: "Connection id",
        placeholder: "connection-id",
      }),
    },
  },
  help: {
    summary:
      "Rotate connection credentials and print the new one-time connection URL",
    description:
      "Replaces the connection's credentials: the old URL stops working and the new one prints exactly once. Use it after a suspected leak or on a rotation schedule. A connection that a Service uses can't be rotated: delete it, then connect the Service again with 'postgres connection create <database> --service <service>'. The exact connection id is the consent token. stdout gets the pooled URL your app connects with; the human output on stderr and --json (directConnectionString) also give a direct URL that skips the pooler, for pg_dump and pg_restore.",
    examples: ["postgres connection rotate conn_123 --confirm conn_123"],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const connectionId = args.positionals.connection.trim();
    if (!connectionId) {
      const example = `${CLI_NAME} postgres connection rotate <connection-id> --confirm <connection-id>`;
      throw new CliStructuredError(
        "POSTGRES.CONNECTION_ID_REQUIRED",
        "Connection id required",
        {
          why: "Database connection rotation needs a connection id.",
          nextActions: [
            {
              kind: "user-choice",
              label: "Pass the connection id to rotate.",
            },
            { kind: "run-command", label: example, command: example },
          ],
        },
      );
    }

    const provider = await resolvePostgresProviderOnly(ctx);
    const connection = await provider.showConnection(connectionId, {
      failureSummary: "Failed to rotate database connection",
      signal: ctx.signal,
    });
    if (connection.service) {
      throw connectionInUseError(connection, connection.service);
    }

    await ctx.prompt.consent(CONSENT_QUESTION, { token: connectionId });

    const rotated = await provider.rotateConnection(connectionId, {
      signal: ctx.signal,
    });

    const result: DatabaseConnectionRotateResult = {
      connection: rotated.connection,
      database: rotated.database,
      connectionString: rotated.connectionString,
      directConnectionString: rotated.directConnectionString,
    };
    const subject = result.database
      ? `"${result.database.name}"`
      : `connection ${result.connection.id}`;
    return ok(
      ctx.present(
        { data: result },
        {
          human: () =>
            secretBlocks(
              `Rotated credentials for ${subject}. The previous credentials no longer work.`,
              result,
            ),
          stdout: () => [[result.connectionString]],
          json: () => serializeDatabaseConnectionRotate(result),
          next: () => [],
        },
      ),
    );
  },
});
