/** The `auth workspace list` command. */

import {
  defineCommand,
  type Presentations,
  type Session,
} from "@prisma/cli-engine";
import { type NextAction, ok } from "@prisma/cli-engine/protocol";
import { sessionsForDisplay } from "../../auth/credential-manager";
import { environmentCredentialInForce } from "../../auth/service-token";
import { CLI_NAME } from "../../cli-name";
import { outputSchemaFor } from "../../result-schemas";
import { ENVIRONMENT_CREDENTIAL_NOTICE } from "./credential-card";
import {
  type SessionUser,
  type SessionWorkspace,
  sessionLabel,
  sessionUser,
  sessionUserLabel,
  sessionWorkspace,
} from "./session-ref";

const LOGIN_NEXT_ACTION: NextAction = {
  kind: "run-command",
  label: "Authorize a workspace",
  command: `${CLI_NAME} auth login`,
};

export interface WorkspaceListResult {
  readonly sessions: readonly Session[];
  readonly selectedWorkspaceId: string | undefined;
  readonly environmentCredentialInForce: boolean;
}

export interface WorkspaceListItem {
  readonly workspace: SessionWorkspace;
  readonly user?: SessionUser;
  readonly current: boolean;
  /** When the session's credential expires, if it says. */
  readonly expiresAt?: string;
}

/** What `auth workspace list` prints under `--json`. */
export interface WorkspaceListJson {
  /** The sessions are this machine's; nothing scopes the list. */
  context: object;
  /** Whether a PRISMA_SERVICE_TOKEN credential overrides the sessions. */
  environmentCredentialInForce: boolean;
  /** The workspace commands use now; left out when none is selected. */
  currentWorkspace?: SessionWorkspace;
  items: WorkspaceListItem[];
  count: number;
}

export function serializeWorkspaceList(
  result: WorkspaceListResult,
): WorkspaceListJson {
  const current = result.sessions.find(
    (session) => session.workspaceId === result.selectedWorkspaceId,
  );
  return {
    context: {},
    environmentCredentialInForce: result.environmentCredentialInForce,
    currentWorkspace:
      current === undefined ? undefined : sessionWorkspace(current),
    items: result.sessions.map(
      (session): WorkspaceListItem => ({
        workspace: sessionWorkspace(session),
        user: sessionUser(session),
        current: session.workspaceId === result.selectedWorkspaceId,
        expiresAt: session.expiresAt?.toISOString(),
      }),
    ),
    count: result.sessions.length,
  };
}

function listPresentations(result: WorkspaceListResult): Presentations {
  const columns = ["workspace", "user", "id", "status"];
  const rows = result.sessions.map((session) => [
    sessionLabel(session),
    sessionUserLabel(session) ?? "",
    session.workspaceId,
    session.workspaceId === result.selectedWorkspaceId ? "current" : "",
  ]);
  return {
    human: () => [
      {
        kind: "summary",
        status: "info",
        text: "Listing your workspace sessions on this machine.",
      },
      ...(result.environmentCredentialInForce
        ? [
            {
              kind: "summary",
              status: "info",
              text: ENVIRONMENT_CREDENTIAL_NOTICE,
            } as const,
          ]
        : []),
      ...(result.sessions.length === 0
        ? [
            {
              kind: "summary",
              status: "info",
              text: "No workspace sessions found.",
            } as const,
          ]
        : [{ kind: "table", columns, rows } as const]),
    ],
    stdout: () =>
      result.sessions.map((session) => [
        sessionLabel(session),
        sessionUserLabel(session) ?? "",
        session.workspaceId,
        session.workspaceId === result.selectedWorkspaceId ? "current" : "",
      ]),
    json: () => serializeWorkspaceList(result),
    next: () => (result.sessions.length === 0 ? [LOGIN_NEXT_ACTION] : []),
  };
}

export const authWorkspaceListCommand = defineCommand({
  outputSchema: outputSchemaFor("auth workspace list"),
  managesCredentials: true,
  help: {
    summary: "List your workspace sessions",
    description:
      "Each 'auth login' stores one session per workspace. This lists the sessions on this machine and marks the current one, which every workspace-scoped command targets unless a PRISMA_SERVICE_TOKEN credential is set; that credential overrides stored sessions.",
    examples: ["auth workspace list", "auth workspace list --json"],
  },
  handler: async (_args, ctx) => {
    const stored = await sessionsForDisplay(ctx.credentialManager);
    const result: WorkspaceListResult = {
      sessions: stored.sessions,
      selectedWorkspaceId: stored.selectedWorkspaceId,
      environmentCredentialInForce: environmentCredentialInForce(ctx.env),
    };
    return ok(ctx.present({ data: result }, listPresentations(result)));
  },
});
