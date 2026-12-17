/** The `auth workspace logout` command: ends one workspace session. */

import {
  defineCommand,
  noDataLines,
  type Presentations,
  positional,
} from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { environmentCredentialInForce } from "../../auth/service-token";
import { CLI_NAME } from "../../cli-name";
import { outputSchemaFor } from "../../result-schemas";
import { ENVIRONMENT_CREDENTIAL_NOTICE } from "./credential-card";
import {
  requireSession,
  type SessionUser,
  type SessionWorkspace,
  sessionLabel,
  sessionUser,
  sessionUserLabel,
  sessionWorkspace,
} from "./session-ref";

/** What the command prints under `--json`. */
export type WorkspaceLogoutJson = WorkspaceLogoutResult;

export interface WorkspaceLogoutResult {
  readonly workspace: SessionWorkspace;
  readonly user?: SessionUser;
  /** Whether it was the current workspace, as `auth workspace list`'s
   *  `current` says. */
  readonly wasCurrent: boolean;
}

function logoutPresentations(
  spec: {
    readonly label: string;
    readonly user: string | undefined;
    readonly wasSelected: boolean;
    readonly environmentCredentialInForce: boolean;
  },
  result: WorkspaceLogoutResult,
): Presentations {
  const rows = [
    { label: "workspace", value: spec.label },
    ...(spec.user === undefined ? [] : [{ label: "user", value: spec.user }]),
  ];
  return {
    json: (): WorkspaceLogoutJson => result,
    human: () => [
      {
        kind: "summary",
        status: "info",
        text: "Ending a workspace session.",
      },
      { kind: "fields", rows },
      {
        kind: "summary",
        status: "ok",
        text: spec.wasSelected
          ? "Ended the current workspace session; no replacement was selected."
          : "Ended the workspace session.",
      },
      ...(spec.environmentCredentialInForce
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
      "Ending a workspace session has no data; its exit code is the result.",
    ),
    next: () => [
      {
        kind: "run-command",
        label: "List your workspace sessions",
        command: `${CLI_NAME} auth workspace list`,
      },
      ...(spec.wasSelected
        ? [
            {
              kind: "run-command",
              label: "Make another session current",
              command: `${CLI_NAME} auth workspace use <id>`,
            } as const,
          ]
        : []),
    ],
  };
}

export const authWorkspaceLogoutCommand = defineCommand({
  outputSchema: outputSchemaFor("auth workspace logout"),
  managesCredentials: true,
  args: {
    positionals: {
      workspace: positional.string({
        brief: "Workspace id or name",
        placeholder: "id-or-name",
      }),
    },
  },
  help: {
    summary: "End one workspace session",
    description:
      "Removes the stored session for one workspace and leaves the others in place. To clear every session on this machine, use 'auth logout'.",
    examples: ["auth workspace logout my-workspace"],
  },
  handler: async (args, ctx) => {
    const stored = await ctx.credentialManager.sessions();
    const session = requireSession(stored.sessions, args.positionals.workspace);
    const wasSelected = session.workspaceId === stored.selectedWorkspaceId;
    await ctx.credentialManager.endSession(session.workspaceId);
    const result: WorkspaceLogoutResult = {
      workspace: sessionWorkspace(session),
      user: sessionUser(session),
      wasCurrent: wasSelected,
    };
    return ok(
      ctx.present(
        { data: result },
        logoutPresentations(
          {
            label: sessionLabel(session),
            user: sessionUserLabel(session),
            wasSelected,
            environmentCredentialInForce: environmentCredentialInForce(ctx.env),
          },
          result,
        ),
      ),
    );
  },
});
