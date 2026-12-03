/**
 * `init --db`: after init's local steps, give the app a Prisma Postgres
 * database. Signs in through the browser when no session is in force
 * (as `auth login` does), creates a Project and links this directory to
 * it (as `project create` does) unless the directory is already linked,
 * then creates a database in that Project (as `postgres create` does)
 * and prints its connection URL once.
 */
import path from "node:path";
import {
  type Block,
  type CommandContext,
  type CredentialManager,
  credentialsRequiredError,
  credentialWorkspaceId,
} from "@prisma/cli-engine";
import { CliStructuredError } from "@prisma/cli-engine/protocol";
import { performLogin } from "../auth/operations";
import { readLocalResolutionPin } from "../lib/project/local-pin";
import { isValidProjectSetupName } from "../lib/project/setup";
import type { DatabaseCreateResult } from "../types/database";
import { loginWorkspaceUnknownError } from "./auth/login";
import {
  createPostgresDatabase,
  databaseCreatedBlocks,
} from "./postgres/create";
import { resolvePinnedProject } from "./project/context";
import { createAndLinkProject } from "./project/create";
import { resolveActiveWorkspace } from "./resources-shared/workspace";

/** The sign-in page's utm_medium for a sign-in `init --db` starts, the
 *  value Prisma 7's `init --db` sent. */
export const INIT_DB_UTM_MEDIUM = "command-init-db";

const SIGN_IN_STEP = "Sign in via your browser";

export interface InitDatabaseReport {
  /** "browser" when init ran the browser sign-in; "existing" when a
   *  stored session or PRISMA_SERVICE_TOKEN was already in force. */
  readonly signIn: "existing" | "browser";
  /** "created" when init created the Project and linked this directory
   *  to it; "existing" when the directory was already linked. */
  readonly project: {
    readonly id: string;
    readonly name: string;
    readonly action: "created" | "existing";
  };
  readonly database: DatabaseCreateResult;
}

export interface InitDatabaseOptions {
  readonly name: string | undefined;
  readonly region: string | undefined;
}

type InitDbContext = CommandContext<unknown, never> & {
  readonly credentialManager: CredentialManager;
};

/** `--name` and `--region` only describe the database `--db` creates. */
export function dbOnlyFlagError(flags: readonly string[]): CliStructuredError {
  const named = flags.map((flag) => `--${flag}`).join(" and ");
  return new CliStructuredError(
    "CLI.INVALID_ARGUMENTS",
    `${named} only applies together with --db.`,
    {
      why: "Without --db, init creates no Project or database, so there is nothing to name or place in a region.",
      nextActions: [
        {
          kind: "user-choice",
          label: `Add --db to create a Prisma Postgres database, or drop ${named}.`,
        },
      ],
    },
  );
}

/** Whether this run can wait for a person to finish a browser sign-in:
 *  stdin is a terminal and the run is not in CI. AI agents and scripts run
 *  without a terminal, so they fail fast instead of waiting. This is the
 *  same test `auth login` uses; it does not see `--no-interactive`, which
 *  the engine does not pass to commands. */
function canAskUser(ctx: InitDbContext): boolean {
  return process.stdin.isTTY === true && !ctx.isCI;
}

/** Signs in through the browser when nothing is signed in. A run that
 *  cannot ask the user fails the way `postgres create` does without
 *  credentials. */
async function ensureSignedIn(
  ctx: InitDbContext,
): Promise<InitDatabaseReport["signIn"]> {
  if ((await ctx.activeCredential()) !== null) {
    return "existing";
  }
  if (!canAskUser(ctx)) {
    throw credentialsRequiredError();
  }
  ctx.report({ kind: "step-started", step: SIGN_IN_STEP });
  try {
    const credential = await performLogin(ctx.env, ctx.signal, {
      utmMedium: INIT_DB_UTM_MEDIUM,
      onVerificationUrl: (url) =>
        ctx.report({ kind: "endpoint", name: "verification", url }),
    });
    const workspaceId = credentialWorkspaceId(credential.token);
    if (workspaceId === undefined) {
      throw loginWorkspaceUnknownError();
    }
    await ctx.credentialManager.createSession(credential, workspaceId);
  } catch (error) {
    ctx.report({
      kind: "step-finished",
      step: SIGN_IN_STEP,
      outcome: "failed",
    });
    throw error;
  }
  ctx.report({ kind: "step-finished", step: SIGN_IN_STEP, outcome: "ok" });
  return "browser";
}

/** The name the Project and database get: `--name`, else the name of
 *  the directory init runs in. */
function resolveName(ctx: InitDbContext, name: string | undefined): string {
  const chosen = (name ?? path.basename(ctx.cwd)).trim();
  if (!isValidProjectSetupName(chosen)) {
    throw new CliStructuredError(
      "CLI.INVALID_ARGUMENTS",
      "--name was given an empty name.",
      {
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Pass --name the name for the Project and database, or leave it out to use this directory's name.",
          },
        ],
      },
    );
  }
  return chosen;
}

export async function provisionInitDatabase(
  ctx: InitDbContext,
  options: InitDatabaseOptions,
): Promise<InitDatabaseReport> {
  const name = resolveName(ctx, options.name);
  const signIn = await ensureSignedIn(ctx);
  const workspace = await resolveActiveWorkspace(ctx);

  const pin = await readLocalResolutionPin(ctx.cwd, ctx.signal);
  let project: InitDatabaseReport["project"];
  if (pin.isErr() || pin.value.kind === "present") {
    // Rerunning init --db, or a directory linked earlier: add the
    // database to that Project rather than creating a second one. An
    // unreadable link is reported by the same resolution step every
    // project-scoped command uses, never silently replaced.
    const target = await resolvePinnedProject(
      ctx,
      workspace,
      undefined,
      "init",
    );
    project = {
      id: target.project.id,
      name: target.project.name,
      action: "existing",
    };
  } else {
    const linked = await createAndLinkProject(ctx, workspace, name, undefined);
    project = {
      id: linked.project.id,
      name: linked.project.name,
      action: "created",
    };
  }

  // Pass the Project chosen above, so the database lands in the Project the
  // report names even if the directory's link changes meanwhile.
  const database = await createPostgresDatabase(
    ctx,
    { name, region: options.region, project: project.id },
    "init",
  );
  return { signIn, project, database };
}

/** The human lines `--db` adds under init's own card. */
export function initDatabaseBlocks(report: InitDatabaseReport): Block[] {
  return [
    {
      kind: "summary",
      status: "ok",
      text:
        report.project.action === "created"
          ? `Created Project "${report.project.name}" and linked this directory to it.`
          : `Using Project "${report.project.name}", which this directory is linked to.`,
    },
    ...databaseCreatedBlocks(report.database),
  ];
}
