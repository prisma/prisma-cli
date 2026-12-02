/** The `postgres create` command. */
import { defineCommand, flag, positional } from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import { ensureProjectId } from "../../controllers/database";
import type { DatabaseCreateResult } from "../../types/database";
import {
  branchFlag,
  type PostgresCommandContext,
  projectFlag,
  resolvePostgresContext,
} from "./context";
import { postgresTargetLabel, secretBlocks } from "./presentation";

/** Creates a Prisma Postgres database in a Branch of the project this
 *  directory is linked to (or the one `project` names). Shared by
 *  `postgres create` and `init --db`. */
export async function createPostgresDatabase(
  ctx: PostgresCommandContext,
  input: {
    readonly name: string;
    readonly region?: string;
    readonly project?: string;
    readonly branch?: string;
  },
  commandName: string,
): Promise<DatabaseCreateResult> {
  const { provider, projectId, projectName } = await resolvePostgresContext(
    ctx,
    { project: input.project, branch: input.branch },
    commandName,
  );
  const created = await provider.createDatabase({
    projectId,
    name: input.name,
    branchName: input.branch,
    region: input.region,
    signal: ctx.signal,
  });
  return {
    projectId,
    projectName,
    database: ensureProjectId(created.database, projectId),
    connection: created.connection,
    connectionString: created.connectionString,
  };
}

/** The human card for a created database: the headline, then its
 *  one-time connection URL. */
export function databaseCreatedBlocks(result: DatabaseCreateResult) {
  return secretBlocks(
    `Created database "${result.database.name}" in ${postgresTargetLabel(result.projectName, result.database.branchName)}.`,
    result.connectionString,
  );
}

export const postgresCreateCommand = defineCommand({
  args: {
    positionals: {
      name: positional.string({
        brief: "Database name",
        placeholder: "name",
      }),
    },
    flags: {
      region: flag.string({
        brief:
          "Prisma Postgres region id; set it when the data must live near a location",
        placeholder: "region",
      }),
      project: projectFlag,
      branch: branchFlag,
    },
  },
  help: {
    summary:
      "Create a Prisma Postgres database and print its one-time connection URL",
    description:
      "Creates a database in a Branch of the project and prints its connection URL exactly once; store it now, nothing prints it again. Mint further URLs for other consumers with 'postgres connection create'.",
    examples: [
      "postgres create my-db",
      "postgres create my-db --branch feature/foo --region eu-central-1",
    ],
  },
  needs: { credentials: true },
  handler: async (args, ctx) => {
    const name = args.positionals.name.trim();
    if (!name) {
      const example = `${CLI_NAME} postgres create <name>`;
      throw new CliStructuredError(
        "POSTGRES.USAGE_ERROR",
        "Database name required",
        {
          why: "Database create needs a non-empty name.",
          nextActions: [
            { kind: "user-choice", label: "Pass a database name." },
            { kind: "run-command", label: example, command: example },
          ],
        },
      );
    }

    const result = await createPostgresDatabase(
      ctx,
      {
        name,
        region: args.flags.region,
        project: args.flags.project,
        branch: args.flags.branch,
      },
      "postgres create",
    );
    return ok(
      ctx.present(
        { data: result },
        {
          human: () => databaseCreatedBlocks(result),
          stdout: () => [result.connectionString],
          json: () => result,
          next: () => [],
        },
      ),
    );
  },
});
