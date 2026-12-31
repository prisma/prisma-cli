/** The `postgres connection list` command. */

import {
  type Block,
  defineCommand,
  type Presentations,
} from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { serializeDatabaseConnectionList } from "../../presenters/database";
import { outputSchemaFor } from "../../result-schemas";
import type {
  DatabaseConnectionListResult,
  DatabaseConnectionSummary,
} from "../../types/database";
import {
  branchFlag,
  databasePositional,
  projectFlag,
  resolvePostgresDatabase,
} from "./context";

const TITLE = "Listing database connection metadata.";

function variableKeys(connection: DatabaseConnectionSummary): string {
  return connection.variables.map(({ key }) => key).join(", ");
}

/** The Service that uses the connection, and the variables it fills. */
function serviceCell(connection: DatabaseConnectionSummary): string {
  if (connection.service === null) {
    return "—";
  }
  const keys = variableKeys(connection);
  return keys
    ? `${connection.service.name} (${keys})`
    : connection.service.name;
}

function connectionRows(result: DatabaseConnectionListResult): string[][] {
  return result.connections.map((connection) => [
    connection.name,
    connection.id,
    connection.createdAt ?? "unknown",
    serviceCell(connection),
  ]);
}

/** The stdout rows: an absent creation time or Service is an empty field. */
function connectionStdoutRows(
  result: DatabaseConnectionListResult,
): string[][] {
  return result.connections.map((connection) => [
    connection.name,
    connection.id,
    connection.createdAt ?? "",
    connection.service?.name ?? "",
    variableKeys(connection),
  ]);
}

function listPresentations(
  result: DatabaseConnectionListResult,
): Presentations {
  const rows = connectionRows(result);
  const stdoutRows = connectionStdoutRows(result);
  return {
    next: () => [],
    human: (): Block[] => [
      { kind: "summary", status: "info", text: TITLE },
      {
        kind: "fields",
        rows: [{ label: "database", value: result.database.name }],
      },
      ...(rows.length === 0
        ? [
            {
              kind: "summary" as const,
              status: "info" as const,
              text: "No database connections found.",
            },
          ]
        : [
            {
              kind: "table" as const,
              columns: ["Name", "Id", "Created", "Service"],
              rows,
            },
          ]),
    ],
    stdout: () => stdoutRows,
    json: () => serializeDatabaseConnectionList(result),
  };
}

export const postgresConnectionListCommand = defineCommand({
  outputSchema: outputSchemaFor("postgres connection list"),
  args: {
    positionals: { database: databasePositional },
    flags: { project: projectFlag, branch: branchFlag },
  },
  help: {
    summary: "List database connection metadata without secret values",
    description:
      "Each connection is an independent credential for the same database, so one consumer's access can be rotated or revoked without breaking the others. Listing shows metadata only, and for a connection that a Service uses, the Service and the variable that holds the URL; connection URLs print once, at create or rotate, and never again.",
    examples: [
      "postgres connection list db_123",
      "postgres connection list acme-preview --branch preview --json",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const { provider, projectId, projectName, database } =
      await resolvePostgresDatabase(
        ctx,
        args.flags,
        args.positionals.database,
        "postgres connection list",
      );
    const connections = await provider.listConnections(database.id, {
      signal: ctx.signal,
    });

    const result: DatabaseConnectionListResult = {
      projectId,
      projectName,
      database,
      connections,
    };
    return ok(ctx.present({ data: result }, listPresentations(result)));
  },
});
