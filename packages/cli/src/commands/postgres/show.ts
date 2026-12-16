/** The `postgres show` command. */

import {
  type Block,
  defineCommand,
  type Presentations,
} from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { fieldLines } from "../../output/data-lines";
import { serializeDatabaseShow } from "../../presenters/database";
import { outputSchemaFor } from "../../result-schemas";
import type { DatabaseShowResult } from "../../types/database";
import {
  branchFlag,
  databasePositional,
  projectFlag,
  resolvePostgresDatabase,
} from "./context";
import {
  branchLabel,
  type FieldRow,
  formatStatus,
  statusValue,
} from "./presentation";

const TITLE = "Showing database metadata.";

function fieldRows(result: DatabaseShowResult): FieldRow[] {
  return [
    { label: "project", value: result.projectName },
    { label: "database", value: result.database.name },
    { label: "id", value: result.database.id },
    { label: "branch", value: branchLabel(result.database) },
    { label: "region", value: result.database.region ?? "unknown" },
    { label: "status", value: formatStatus(result.database) },
    { label: "connections", value: String(result.connections.length) },
  ];
}

/** The stdout mirror of the field rows: same labels, raw values. An
 *  absent branch, region or status is an empty field rather than the
 *  word the card shows a reader. */
function stdoutFieldRows(result: DatabaseShowResult): FieldRow[] {
  return [
    { label: "project", value: result.projectName },
    { label: "database", value: result.database.name },
    { label: "id", value: result.database.id },
    { label: "branch", value: result.database.branchName ?? "" },
    { label: "region", value: result.database.region ?? "" },
    { label: "status", value: statusValue(result.database) },
    { label: "connections", value: String(result.connections.length) },
  ];
}

function showPresentations(result: DatabaseShowResult): Presentations {
  const rows = fieldRows(result);
  return {
    json: () => serializeDatabaseShow(result),
    next: () => [],
    human: (): Block[] => [
      { kind: "summary", status: "info", text: TITLE },
      { kind: "fields", rows },
    ],
    stdout: () => fieldLines(stdoutFieldRows(result)),
  };
}

export const postgresShowCommand = defineCommand({
  outputSchema: outputSchemaFor("postgres show"),
  args: {
    positionals: { database: databasePositional },
    flags: { project: projectFlag, branch: branchFlag },
  },
  help: {
    summary: "Show database metadata without secret values",
    description:
      "Shows a database's name, branch, region, and status. Connection URLs are secrets printed once, by 'postgres create' or 'postgres connection rotate'; this command never reveals them.",
    examples: [
      "postgres show db_123",
      "postgres show acme-preview --branch preview --json",
      "postgres show @shop.db",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const { provider, projectId, projectName, database } =
      await resolvePostgresDatabase(
        ctx,
        args.flags,
        args.positionals.database,
        "postgres show",
      );
    const connections = await provider.listConnections(database.id, {
      signal: ctx.signal,
    });

    const result: DatabaseShowResult = {
      projectId,
      projectName,
      database,
      connections,
    };
    return ok(ctx.present({ data: result }, showPresentations(result)));
  },
});
