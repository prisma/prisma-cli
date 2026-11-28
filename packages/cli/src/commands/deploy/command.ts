import {
  type AnyCommand,
  type CommandContext,
  defineCommand,
  flag,
  type PresentedResult,
} from "@prisma/cli-engine";
import {
  type CliStructuredError,
  notOk,
  type Result,
} from "@prisma/cli-engine/protocol";
import {
  type ComposerConfig,
  composerAppSign,
  composerSectionMissingError,
  deployConfigSection,
} from "./config";
import { projectFlagOnComposerDeployError } from "./errors";
import { deploySingleApp } from "./single-app";

/** Composer's `deploy` handler, as the engine calls it: Composer's own flags and its validated section. */
type ComposerDeployHandler = (
  args: {
    readonly flags: Record<string, unknown>;
    readonly positionals: Record<string, unknown>;
  },
  ctx: CommandContext<ComposerConfig>,
) => Promise<Result<PresentedResult<unknown>, CliStructuredError>>;

function stringFlag(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * `deploy`: Composer's deploy for a repository with a Composer config, a
 * single-app deploy for every other repository. Composer's command is
 * taken as a parameter so its flags stay Composer's own definitions.
 */
export function createDeployCommand(composerDeploy: AnyCommand) {
  if (composerDeploy.kind !== "result-command") {
    throw new Error("Composer's deploy must be a result command");
  }
  const runComposerDeploy = composerDeploy.handler as ComposerDeployHandler;

  return defineCommand({
    help: {
      summary:
        "Deploy the app in this folder to Prisma Cloud: build it, upload it, start it, and send traffic to it once it listens",
      description:
        "What is deployed depends on the repository. With a `composer` section in prisma.config.ts, this deploys the Prisma Composer app whose root is the entry module's default export, with its services, databases and buckets. Without one, this is a single-app deploy: it deploys the one app in this folder as a service of a Project, with no framework rules. A single-app deploy runs the app's own commands, called its Build settings. Install comes from the lockfile. Build is the `build` script of package.json. Start is the first of: the `start` script unless it runs a development server, a server file or a static site that the build wrote, an entry file such as index.ts. The app must listen on the port in the PORT environment variable. Each Build setting can be replaced in the `app` section of prisma.config.ts, called the App config: `install`, `build`, `start`, `static` (a folder of static files to serve) and `port`. The Project is the one this folder is linked to, or the one --project names. The app starts on Prisma Cloud before it gets traffic: when it exits or opens no port, the deploy fails and the version that serves traffic stays the same. A single-app deploy does not use --entry, --report or --build-id.",
      examples: [
        "{bin} deploy",
        "{bin} deploy --environment staging",
        "{bin} deploy --project my-project --name web",
        "{bin} deploy --entry other-module.ts",
      ],
    },
    args: {
      flags: {
        ...composerDeploy.args.flags,
        name: flag.string({
          brief:
            "Deploy the app under this name. A different name is a separate app on Prisma Cloud. Default for a Composer app: the name its root module declares. Default for a single-app deploy: the `name` in package.json, else the folder name; it names the service",
          placeholder: "name",
        }),
        project: flag.string({
          brief:
            "Single-app deploy only: the Project to deploy into, by id or name (default: the project this directory is linked to). A Composer app is deployed into the project named after the app",
          placeholder: "id-or-name",
        }),
      },
    },
    needs: { config: deployConfigSection, credentials: true },
    // A single-app deploy reads the deployment's log over a WebSocket,
    // which needs the access token itself.
    managesCredentials: true,
    handler: async (args, ctx) => {
      const { config } = ctx;
      // Composer's flags are declared by spreading, so their types are not known here.
      const flags: Record<string, unknown> = args.flags;
      if (config !== undefined) {
        if (args.flags.project !== undefined) {
          return notOk(projectFlagOnComposerDeployError());
        }
        return runComposerDeploy(args, { ...ctx, config });
      }

      const sign = composerAppSign({
        entry: stringFlag(flags.entry),
        cwd: ctx.cwd,
        configFiles: ctx.configFiles,
      });
      if (sign !== undefined) {
        return notOk(composerSectionMissingError(sign));
      }

      return deploySingleApp(
        {
          project: args.flags.project,
          name: args.flags.name,
          environment: stringFlag(flags.environment),
        },
        ctx,
      );
    },
  });
}
