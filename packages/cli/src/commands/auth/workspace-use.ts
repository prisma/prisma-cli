/** The `auth workspace use` command: it SELECTS among the sessions you
 *  have — it never creates one, and never opens a browser. */

import {
  type CredentialManager,
  defineCommand,
  type Presentations,
  positional,
  type Session,
  type StoredSessions,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import { sessionsForDisplay } from "../../auth/credential-manager";
import { environmentCredentialInForce } from "../../auth/service-token";
import { CLI_NAME } from "../../cli-name";
import { outputSchemaFor } from "../../result-schemas";
import { ENVIRONMENT_CREDENTIAL_NOTICE } from "./credential-card";
import {
  requireSession,
  resolveSessionRef,
  type SessionUser,
  type SessionWorkspace,
  sessionChoiceLabel,
  sessionLabel,
  sessionUser,
  sessionUserLabel,
  sessionWorkspace,
} from "./session-ref";

/** What the command prints under `--json`. */
export type WorkspaceUseJson = WorkspaceUseResult;

export interface WorkspaceUseResult {
  /** `name` is `null` when unknown: create-prisma reads it as a required
   *  key until it accepts an absent field. */
  readonly workspace: { readonly id: string; readonly name: string | null };
  readonly user?: SessionUser;
  /** Left out when no workspace was current before. */
  readonly previousWorkspace?: SessionWorkspace;
}

function noWorkspaceSessionsError(): CliStructuredError {
  return new CliStructuredError(
    "AUTH.NO_WORKSPACE_SESSIONS",
    "You have no workspace sessions to select from.",
    {
      nextActions: [
        {
          kind: "run-command",
          label: "Sign in and pick a workspace in the browser",
          command: `${CLI_NAME} auth login`,
        },
      ],
    },
  );
}

function usePresentations(
  spec: {
    readonly session: Session;
    readonly previous: Session | undefined;
    readonly environmentCredentialInForce: boolean;
  },
  result: WorkspaceUseResult,
): Presentations {
  const user = sessionUserLabel(spec.session);
  const rows = [
    ...(spec.previous === undefined
      ? []
      : [{ label: "previous", value: sessionLabel(spec.previous) }]),
    { label: "workspace", value: sessionLabel(spec.session) },
    ...(user === undefined ? [] : [{ label: "user", value: user }]),
  ];
  return {
    json: (): WorkspaceUseJson => result,
    human: () => [
      {
        kind: "summary",
        status: "info",
        text: "Switching the current workspace session.",
      },
      { kind: "fields", rows },
      {
        kind: "summary",
        status: "ok",
        text: "Current workspace session updated.",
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
    stdout: () => [[spec.session.workspaceId]],
    next: () => [
      {
        kind: "run-command",
        label: "Show the signed-in identity",
        command: `${CLI_NAME} auth whoami`,
      },
      {
        kind: "run-command",
        label: "List projects",
        command: `${CLI_NAME} project list`,
      },
    ],
  };
}

export const authWorkspaceUseCommand = defineCommand({
  outputSchema: outputSchemaFor("auth workspace use"),
  managesCredentials: true,
  args: {
    positionals: {
      workspace: positional.optionalString({
        brief: "Workspace id or name",
        placeholder: "id-or-name",
      }),
    },
  },
  help: {
    summary: "Make a workspace session current: commands target that workspace",
    description:
      "Switches which workspace subsequent commands target. This changes local CLI state only; nothing is created or modified on the platform. Run without an argument to pick from your stored sessions. A PRISMA_SERVICE_TOKEN credential, when set, overrides stored sessions: commands keep targeting its workspace regardless of the selection here.",
    examples: ["auth workspace use", "auth workspace use my-workspace"],
  },
  handler: async (args, ctx) => {
    const ref = args.positionals.workspace?.trim();
    const stored = ref
      ? await sessionsForRef(ctx.credentialManager, ref)
      : await sessionsForDisplay(ctx.credentialManager);
    if (stored.sessions.length === 0) {
      throw noWorkspaceSessionsError();
    }
    const chosen = ref
      ? requireSession(stored.sessions, ref)
      : await promptForSession(stored, ctx.prompt.select);
    const previous = stored.sessions.find(
      (session) => session.workspaceId === stored.selectedWorkspaceId,
    );

    const session = await ctx.credentialManager.selectSession(
      chosen.workspaceId,
    );
    const result: WorkspaceUseResult = {
      workspace: {
        id: session.workspaceId,
        name: session.workspaceName ?? null,
      },
      user: sessionUser(session),
      previousWorkspace:
        previous === undefined ? undefined : sessionWorkspace(previous),
    };
    return ok(
      ctx.present(
        { data: result },
        usePresentations(
          {
            session,
            previous,
            environmentCredentialInForce: environmentCredentialInForce(ctx.env),
          },
          result,
        ),
      ),
    );
  },
});

/** An explicit ref is a local switch: it resolves against stored state and
 *  waits for no lookup. Only a ref that matches nothing looks metadata up,
 *  because a session saved before names were stored may be the one meant. */
async function sessionsForRef(
  manager: CredentialManager,
  ref: string,
): Promise<StoredSessions> {
  const stored = await manager.sessions();
  if (resolveSessionRef(stored.sessions, ref).kind !== "no-match") {
    return stored;
  }
  return sessionsForDisplay(manager);
}

async function promptForSession(
  stored: StoredSessions,
  select: <T extends string>(
    question: string,
    options: ReadonlyArray<{ value: T; label: string }>,
  ) => Promise<T>,
): Promise<Session> {
  if (stored.sessions.length === 1) {
    return stored.sessions[0];
  }
  const workspaceId = await select(
    "Select a workspace",
    stored.sessions.map((session) => ({
      value: session.workspaceId,
      label: `${sessionChoiceLabel(session)} (${session.workspaceId})${
        session.workspaceId === stored.selectedWorkspaceId ? " current" : ""
      }`,
    })),
  );
  return requireSession(stored.sessions, workspaceId);
}
