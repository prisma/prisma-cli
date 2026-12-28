/** The `postgres create` command. */

import {
  credentialsRequiredError,
  defineCommand,
  flag,
  positional,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import { ensureProjectId } from "../../controllers/database";
import { serializeDatabaseCreate } from "../../presenters/database";
import { outputSchemaFor } from "../../result-schemas";
import type { DatabaseCreateResult } from "../../types/database";
import { branchFlag, projectFlag, resolvePostgresContext } from "./context";
import { createInConfig } from "./create-in-config";
import {
  flagWithServiceError,
  variableWithoutServiceError,
} from "./create-in-config-errors";
import { postgresTargetLabel, secretBlocks } from "./presentation";

export const postgresCreateCommand = defineCommand({
  outputSchema: outputSchemaFor("postgres create"),
  args: {
    positionals: {
      name: positional.string({
        brief: "Database name",
        placeholder: "name",
      }),
    },
    flags: {
      service: flag.string({
        brief:
          "Service that uses the database, by its name in prisma.config.ts; adds the database to that file instead of creating it now",
        placeholder: "service",
      }),
      variable: flag.string({
        brief:
          "With --service: variable that holds the URL; must end in _URL (default: DATABASE_URL)",
        placeholder: "NAME",
      }),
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
      "Create a Prisma Postgres database, or add one to your app with --service",
    description:
      "Creates a database in a Branch of the project and prints its connection URL exactly once; store it now, nothing prints it again. Create more URLs with 'postgres connection create'. stdout gets the pooled URL; the human output on stderr and --json (directConnectionString) also give a direct URL that skips the pooler, for pg_dump and pg_restore. With --service, creates nothing on the platform and prints no URL. It creates prisma.config.ts with the Service and the database in it, and installs the packages the file needs. If the app already has a prisma.config.ts, it changes nothing and prints the lines to add. The next 'prisma deploy' creates the database, runs the migrate command, and gives the URL to every Service in the file. Each preview environment gets its own empty database. If you remove the database from the file, the next deploy deletes it with its data. --region, --project and --branch do not work with --service.",
    examples: [
      "postgres create my-db",
      "postgres create my-db --branch feature/foo --region eu-central-1",
      "postgres create my-db --service web",
      "postgres create orders --service web --variable ORDERS_URL",
    ],
  },
  installsPackages: true,
  handler: async (args, ctx) => {
    const name = args.positionals.name.trim();
    const { service, variable } = args.flags;
    if (service === undefined) {
      if (variable !== undefined) {
        throw variableWithoutServiceError(name, variable);
      }
      if ((await ctx.activeCredential()) === null) {
        throw credentialsRequiredError();
      }
    }
    if (!name) {
      const example = `${CLI_NAME} postgres create <name>`;
      throw new CliStructuredError(
        "POSTGRES.NAME_REQUIRED",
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

    if (service !== undefined) {
      const request = { name, service, variable };
      const platformFlag = (["region", "project", "branch"] as const).find(
        (flagName) => args.flags[flagName] !== undefined,
      );
      if (platformFlag !== undefined) {
        throw flagWithServiceError(platformFlag, request);
      }
      return createInConfig(request, ctx);
    }

    const { provider, projectId, projectName } = await resolvePostgresContext(
      ctx,
      args.flags,
      "postgres create",
    );
    const created = await provider.createDatabase({
      projectId,
      name,
      branchName: args.flags.branch,
      region: args.flags.region,
      signal: ctx.signal,
    });

    const result: DatabaseCreateResult = {
      projectId,
      projectName,
      database: ensureProjectId(created.database, projectId),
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
              `Created database "${result.database.name}" in ${postgresTargetLabel(projectName, result.database.branchName)}.`,
              result,
            ),
          stdout: () => [[result.connectionString]],
          json: () => ({
            target: "platform",
            ...serializeDatabaseCreate(result),
          }),
          next: () => [],
        },
      ),
    );
  },
});
