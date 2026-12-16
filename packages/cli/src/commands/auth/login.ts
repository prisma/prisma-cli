import {
  credentialWorkspaceId,
  defineCommand,
  flag,
  type Presentations,
  type Session,
} from "@prisma/cli-engine";
import {
  CliStructuredError,
  type NextAction,
  ok,
} from "@prisma/cli-engine/protocol";
import { performLogin } from "../../auth/operations";
import { environmentCredentialInForce } from "../../auth/service-token";
import { CLI_NAME } from "../../cli-name";
import { fieldLines } from "../../output/data-lines";
import { outputSchemaFor } from "../../result-schemas";
import { resolveAgentSetupTipCommand } from "./agent-setup-tip";
import { ENVIRONMENT_CREDENTIAL_NOTICE } from "./credential-card";
import {
  type SessionUser,
  type SessionWorkspace,
  sessionLabel,
  sessionUser,
  sessionUserLabel,
  sessionWorkspace,
} from "./session-ref";

const TITLE = "Starting an authenticated CLI session.";
const LOGIN_STEP = "Sign in via your browser";

/** What the command prints under `--json`. */
export type AuthLoginJson = LoginResult;

export interface LoginResult {
  readonly workspace: SessionWorkspace;
  readonly user?: SessionUser;
  readonly environmentCredentialInForce: boolean;
}

/** The minted credential names no workspace, so no session can be
 *  keyed by one. */
function loginWorkspaceUnknownError(): CliStructuredError {
  return new CliStructuredError(
    "AUTH.LOGIN_WORKSPACE_UNKNOWN",
    "Sign-in produced a credential that names no workspace.",
    {
      why: "A workspace session is keyed by the credential's workspace_id claim, and this credential carries none.",
      nextActions: [
        {
          kind: "run-command",
          label: "Sign in again and pick a workspace in the browser",
          command: `${CLI_NAME} auth login`,
        },
      ],
    },
  );
}

function nextActionsFor(
  agentSetupTipCommand: string | null,
): readonly NextAction[] {
  return [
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
    ...(agentSetupTipCommand === null
      ? []
      : [
          {
            kind: "run-command",
            label: "Install Prisma skills for this project",
            command: agentSetupTipCommand,
          } as const,
        ]),
  ];
}

function presentationsFor(
  spec: {
    readonly session: Session;
    readonly environmentCredentialInForce: boolean;
    readonly agentSetupTipCommand: string | null;
  },
  result: LoginResult,
): Presentations {
  const user = sessionUserLabel(spec.session);
  const rows = [
    { label: "status", value: "signed in" },
    ...(user === undefined ? [] : [{ label: "user", value: user }]),
    { label: "workspace", value: sessionLabel(spec.session) },
  ];
  return {
    json: (): AuthLoginJson => result,
    human: () => [
      { kind: "summary", status: "info", text: TITLE },
      { kind: "fields", rows },
      ...(spec.environmentCredentialInForce
        ? [
            {
              kind: "summary",
              status: "info",
              text: ENVIRONMENT_CREDENTIAL_NOTICE,
            } as const,
          ]
        : []),
      ...(spec.agentSetupTipCommand === null
        ? []
        : [
            {
              kind: "summary",
              status: "info",
              text: `Install Prisma skills for this project with ${spec.agentSetupTipCommand}.`,
            } as const,
          ]),
    ],
    stdout: () => fieldLines(rows),
    next: () => nextActionsFor(spec.agentSetupTipCommand),
  };
}

export const authLoginCommand = defineCommand({
  outputSchema: outputSchemaFor("auth login"),
  managesCredentials: true,
  // The person signs in at a URL while the command waits; a script
  // without a browser must be able to read it from the stream.
  streams: true,
  promisedEvents: ["endpoint"],
  args: {
    flags: {
      uiContext: flag.enum({
        values: ["prisma-plugin"],
        brief:
          "Show browser completion guidance for the Prisma plugin in ChatGPT (default: terminal guidance)",
      }),
    },
  },
  help: {
    summary: "Log in to your Prisma platform account",
    description:
      "Opens a browser sign-in and stores a session for one workspace, the account-level container that holds your Projects. Run it again to add a session for another workspace; 'auth workspace use' switches between stored sessions. In CI or other non-interactive environments, skip login and set PRISMA_SERVICE_TOKEN instead.",
    examples: ["auth login"],
  },
  handler: async (args, ctx) => {
    // A blank service token is the single blank-token error, raised
    // before the browser opens rather than after a credential is minted.
    const environmentSession = environmentCredentialInForce(ctx.env);
    ctx.report({ kind: "step-started", step: LOGIN_STEP });
    let session: Session;
    try {
      const credential = await performLogin(ctx.env, ctx.signal, {
        uiContext: args.flags.uiContext,
        onVerificationUrl: (url) =>
          ctx.report({ kind: "endpoint", name: "verification", url }),
      });
      const workspaceId = credentialWorkspaceId(credential.token);
      if (workspaceId === undefined) {
        throw loginWorkspaceUnknownError();
      }
      session = await ctx.credentialManager.createSession(
        credential,
        workspaceId,
      );
    } catch (error) {
      ctx.report({
        kind: "step-finished",
        step: LOGIN_STEP,
        outcome: "failed",
      });
      throw error;
    }
    ctx.report({ kind: "step-finished", step: LOGIN_STEP, outcome: "ok" });

    const agentSetupTipCommand = await resolveAgentSetupTipCommand(ctx);
    const result: LoginResult = {
      workspace: sessionWorkspace(session),
      user: sessionUser(session),
      environmentCredentialInForce: environmentSession,
    };
    return ok(
      ctx.present(
        { data: result },
        presentationsFor(
          {
            session,
            environmentCredentialInForce: environmentSession,
            agentSetupTipCommand,
          },
          result,
        ),
      ),
    );
  },
});
