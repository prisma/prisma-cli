/** The `postgres connection delete` command. */

import {
  type Block,
  defineCommand,
  noDataLines,
  positional,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import type { ConnectionDeleteJson } from "../../presenters/database";
import { outputSchemaFor } from "../../result-schemas";
import { resolvePostgresProviderOnly } from "./context";
import { disconnectService } from "./disconnect-service";

const CONSENT_QUESTION =
  "Deleting this database connection is destructive and requires the exact id.";

export const postgresConnectionDeleteCommand = defineCommand({
  outputSchema: outputSchemaFor("postgres connection delete"),
  args: {
    positionals: {
      connection: positional.string({
        brief: "Connection id",
        placeholder: "connection-id",
      }),
    },
  },
  help: {
    summary: "Delete a database connection after exact id confirmation",
    description:
      "Revokes the credential: anything still using its URL loses access to the database. The database itself and its other connections are untouched. If a Service uses the connection, this disconnects the Service: it also removes the variable that holds the URL and redeploys the Service. The exact connection id is the consent token.",
    examples: ["postgres connection delete conn_123 --confirm conn_123"],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const connectionId = args.positionals.connection.trim();
    if (!connectionId) {
      const example = `${CLI_NAME} postgres connection delete <connection-id> --confirm <connection-id>`;
      throw new CliStructuredError(
        "POSTGRES.CONNECTION_ID_REQUIRED",
        "Connection id required",
        {
          why: "Database connection deletion needs a connection id.",
          nextActions: [
            {
              kind: "user-choice",
              label: "Pass the connection id to delete.",
            },
            { kind: "run-command", label: example, command: example },
          ],
        },
      );
    }

    const provider = await resolvePostgresProviderOnly(ctx);
    const connection = await provider.showConnection(connectionId, {
      failureSummary: "Failed to delete database connection",
      signal: ctx.signal,
    });
    if (connection.service) {
      return disconnectService(ctx, provider, connection, connection.service);
    }

    await ctx.prompt.consent(CONSENT_QUESTION, { token: connectionId });
    await provider.removeConnection(connectionId, { signal: ctx.signal });

    const result: ConnectionDeleteJson = { connection: { id: connectionId } };
    return ok(
      ctx.present(
        { data: result },
        {
          human: (): Block[] => [
            {
              kind: "summary",
              status: "ok",
              text: "Deleting database connection.",
            },
            {
              kind: "fields",
              rows: [{ label: "connection", value: connectionId }],
            },
            {
              kind: "list",
              items: [
                "The connection metadata was deleted. Existing one-time secrets were not shown.",
              ],
            },
          ],
          stdout: noDataLines(
            "A delete has no data; its exit code is the result.",
          ),
          json: () => result,
          next: () => [],
        },
      ),
    );
  },
});
