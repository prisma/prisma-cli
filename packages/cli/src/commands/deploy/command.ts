import { type AnyCommand, defineCommand, flag } from "@prisma/cli-engine";
import { notOk } from "@prisma/cli-engine/protocol";
import {
  composerSectionMissingError,
  deployConfigSection,
  isComposerApp,
} from "./config";
import { type ComposerDeployHandler, deployService } from "./service";

/**
 * `deploy`: Composer's deploy for a repository with a Composer config. A
 * repository without one is deployed as one Service, built from its own
 * commands. Everything Composer's command declares is passed on, because
 * its handler runs here and relies on it; this command replaces only the
 * help, the config section and the text of `--name`. Its level is
 * Composer's too, because it can promise no more than what it passes on
 * (ADR 0008).
 */
export function createDeployCommand(composerDeploy: AnyCommand): AnyCommand {
  if (composerDeploy.kind !== "result-command") {
    throw new Error("Composer's deploy must be a result command");
  }
  const { dependencies } = composerDeploy.needs;
  if (dependencies.length > 0) {
    throw new Error(
      `Composer's deploy needs ${dependencies.join(", ")} installed in the user's folder, and a folder deployed as one Service has no Composer packages`,
    );
  }
  const runComposerDeploy = composerDeploy.handler as ComposerDeployHandler;

  const { help, args, needs, handler } = defineCommand({
    help: {
      summary:
        "Deploy the app in this folder to Prisma Cloud: build it, upload it and start it",
      description:
        "What is deployed depends on the repository. With a `composer` section in prisma.config.ts (or `deploy`, its new name, which needs the Composer release that names it), this deploys the Prisma Composer app whose root is the entry module's default export, with its services, databases and buckets. Without one, this deploys the folder as one Service: one program that answers HTTP requests, or one folder of static files. It works out the repository's own install, build and start commands, prints them, and deploys what the `deploy` section `config(name, { web: service({ install, build, start }) })` with those commands deploys. Install comes from the lockfile. Build is the `build` script of package.json. Start is the first of: the `start` script unless it runs a development server, a server file or a static site that the build wrote, an entry file such as index.ts. A static site is deployed with `static` in place of `start`, a Service with no build step with `build: null`, and a Service with no dependencies with `install: null`. When only the build can show the start, the folder is built once to find it, and the deploy builds it again. A Next.js app with no `start` script is still built and uploaded by this command itself, as the standalone output of `next build`. The Service must listen on the port in the PORT environment variable. Each of these can be replaced in the `service` section of prisma.config.ts: `install`, `build`, `start`, `static` (a folder of static files to serve) and `port`. The Service is deployed into the Project that has its name. A Project groups everything deployed for one app. The first deploy creates it, and needs its region in the PRISMA_REGION environment variable.",
      examples: [
        "{bin} deploy",
        "{bin} deploy --environment staging",
        "{bin} deploy --name web",
        "{bin} deploy --entry other-module.ts",
      ],
    },
    args: {
      positionals: composerDeploy.args.positionals,
      flags: {
        ...composerDeploy.args.flags,
        name: flag.string({
          brief:
            "Deploy under this name. A different name is a separate app on Prisma Cloud, with its own Project. Default for a Composer app: the name its root module declares. Default for one Service: the `name` in package.json, else the folder name",
          placeholder: "name",
        }),
      },
    },
    needs: { config: deployConfigSection },
    handler: async (args, ctx) => {
      const { config } = ctx;
      if (config !== undefined) {
        return runComposerDeploy(args, { ...ctx, config });
      }

      // Composer's flags are declared by spreading, so their types are not known here.
      const flags: Record<string, unknown> = args.flags;
      if (
        isComposerApp({
          entry: typeof flags.entry === "string" ? flags.entry : undefined,
          cwd: ctx.cwd,
          configFiles: ctx.configFiles,
        })
      ) {
        return notOk(composerSectionMissingError(ctx.configFiles));
      }

      return deployService(args, ctx, runComposerDeploy);
    },
  });

  return Object.freeze({
    ...composerDeploy,
    help,
    args,
    needs: { ...composerDeploy.needs, config: needs.config },
    handler,
  });
}
