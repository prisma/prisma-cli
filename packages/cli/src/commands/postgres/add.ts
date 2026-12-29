/** The `postgres add` command. */

import { defineCommand, flag, positional } from "@prisma/cli-engine";
import { outputSchemaFor } from "../../result-schemas";
import { addToConfig } from "./add-to-config";

export const postgresAddCommand = defineCommand({
  outputSchema: outputSchemaFor("postgres add"),
  args: {
    positionals: {
      name: positional.string({
        brief: "Database name",
        placeholder: "name",
      }),
    },
    flags: {
      variable: flag.string({
        brief:
          "Variable that holds the URL; must end in _URL (default: DATABASE_URL)",
        placeholder: "NAME",
      }),
    },
  },
  help: {
    summary:
      "Add a database to your app's prisma.config.ts; the next deploy creates it",
    description:
      "Changes only files in this folder: it needs no sign-in and creates nothing on the platform. It creates prisma.config.ts with your app and the database in it, and installs the packages the file needs. If the app already has a prisma.config.ts, it changes nothing and prints the lines to add. The next 'prisma deploy' creates the database, runs the migrate command, and gives the URL to every Service in the file. Each preview environment gets its own empty database. If you remove the database from the file, the next deploy deletes it with its data. To create a database on the platform now, outside your app's config, use 'prisma postgres create'.",
    examples: [
      "postgres add my-db",
      "postgres add orders --variable ORDERS_URL",
    ],
  },
  installsPackages: true,
  handler: (args, ctx) =>
    addToConfig(
      {
        name: args.positionals.name.trim(),
        variable: args.flags.variable,
      },
      ctx,
    ),
});
