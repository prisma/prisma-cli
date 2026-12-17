import {
  defineCommand,
  noDataLines,
  type Presentations,
} from "@prisma/cli-engine";
import { type NextAction, ok } from "@prisma/cli-engine/protocol";
import { environmentCredentialInForce } from "../../auth/service-token";
import { CLI_NAME } from "../../cli-name";
import { outputSchemaFor } from "../../result-schemas";
import { ENVIRONMENT_CREDENTIAL_NOTICE } from "./credential-card";

const SIGN_IN: NextAction = {
  kind: "run-command",
  label: "Sign in",
  command: `${CLI_NAME} auth login`,
};

/** What the command prints under `--json`. */
export type AuthLogoutJson = LogoutResult;

export interface LogoutResult {
  /** The workspaces whose sessions this run ended. */
  readonly workspaces: readonly { readonly id: string }[];
}

function presentationsFor(
  result: LogoutResult,
  environmentInForce: boolean,
): Presentations {
  const ended = result.workspaces.length;
  const summary =
    ended === 0
      ? "No workspace sessions to end."
      : `Ended ${ended} workspace ${ended === 1 ? "session" : "sessions"}.`;
  return {
    json: (): AuthLogoutJson => result,
    human: () => [
      { kind: "summary", status: "ok", text: summary },
      ...(environmentInForce
        ? [
            {
              kind: "summary",
              status: "info",
              text: ENVIRONMENT_CREDENTIAL_NOTICE,
            } as const,
          ]
        : []),
    ],
    stdout: noDataLines(
      "Signing out has no data; its exit code is the result.",
    ),
    next: () => [SIGN_IN],
  };
}

export const authLogoutCommand = defineCommand({
  outputSchema: outputSchemaFor("auth logout"),
  managesCredentials: true,
  help: {
    summary: "Clear stored authentication credentials",
    description:
      "Ends every workspace session stored on this machine. To end just one and keep the others, use 'auth workspace logout' instead. A credential supplied via PRISMA_SERVICE_TOKEN is not stored here and stays in force.",
    examples: ["auth logout"],
  },
  handler: async (_args, ctx) => {
    const stored = await ctx.credentialManager.sessions();
    await ctx.credentialManager.endAllSessions();
    const result: LogoutResult = {
      workspaces: stored.sessions.map((session) => ({
        id: session.workspaceId,
      })),
    };
    return ok(
      ctx.present(
        { data: result },
        presentationsFor(result, environmentCredentialInForce(ctx.env)),
      ),
    );
  },
});
