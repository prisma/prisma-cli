/**
 * The active workspace for resource commands: the engine's pinned
 * session, reshaped into the legacy `{ id, name }` workspace the
 * operation layer takes.
 */
import { type CommandContext, SERVICE_TOKEN_ENV_VAR } from "@prisma/cli-engine";
import { CliStructuredError } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../../cli-name";
import type { AuthWorkspace } from "../../types/auth";

export function workspaceRequiredError(): CliStructuredError {
  return new CliStructuredError(
    "AUTH.SESSION_WORKSPACE_MISSING",
    "Workspace required",
    {
      why: "This command needs an active workspace, but the authenticated session does not have one.",
      nextActions: [
        {
          kind: "user-choice",
          label: `Run ${CLI_NAME} auth login and choose a workspace.`,
        },
        {
          kind: "run-command",
          label: `${CLI_NAME} auth login`,
          command: `${CLI_NAME} auth login`,
        },
      ],
    },
  );
}

/**
 * The error for a token in PRISMA_SERVICE_TOKEN whose claims name no
 * workspace. The platform mints no such token, so the API is asked about
 * it first: a token the API rejects fails there, with
 * AUTH.SERVICE_TOKEN_REJECTED. Signing in cannot help either way, because
 * the variable overrides stored sessions.
 */
export async function environmentTokenWithoutWorkspace(
  ctx: Pick<CommandContext, "api" | "signal">,
): Promise<CliStructuredError> {
  await ctx.api.GET("/v1/me", { signal: ctx.signal });
  return new CliStructuredError(
    "AUTH.SERVICE_TOKEN_WORKSPACE_MISSING",
    "Workspace required",
    {
      why: `${SERVICE_TOKEN_ENV_VAR} holds a token that names no workspace, and it overrides your stored sessions.`,
      nextActions: [
        {
          kind: "user-choice",
          label: `Set ${SERVICE_TOKEN_ENV_VAR} to a service token for your workspace, or unset it to use your stored sessions.`,
        },
      ],
    },
  );
}

export async function resolveActiveWorkspace(
  ctx: CommandContext<undefined, never>,
): Promise<AuthWorkspace> {
  const credential = await ctx.activeCredential();
  if (credential?.workspaceId === undefined) {
    if (credential?.origin.source === "environment") {
      throw await environmentTokenWithoutWorkspace(ctx);
    }
    throw workspaceRequiredError();
  }
  return {
    id: credential.workspaceId,
    name: credential.workspaceName ?? credential.workspaceId,
  };
}
