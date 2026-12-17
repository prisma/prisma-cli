/**
 * The auth family over the credential manager: every assertion is
 * semantic (envelope / presented / events / exit code / manager state
 * read-back). Byte pins live in golden-rendering.test.ts and
 * whoami.test.ts.
 */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  type Credential,
  defineCommand,
  type Envelope,
  type ManagementApiClient,
} from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import {
  createTestCli,
  mintTestJwt,
  type SessionRecord,
} from "@prisma/cli-engine/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { performLogin, storeLegacyCredential } from "../src/auth/operations";
import { authLoginCommand } from "../src/commands/auth/login";
import { authLogoutCommand } from "../src/commands/auth/logout";
import { authWhoamiCommand } from "../src/commands/auth/whoami";
import { authWorkspaceListCommand } from "../src/commands/auth/workspace-list";
import { authWorkspaceLogoutCommand } from "../src/commands/auth/workspace-logout";
import { authWorkspaceUseCommand } from "../src/commands/auth/workspace-use";
import { attachAccountMetadata } from "./helpers/account-aware-credential-manager";
import { printedResult } from "./helpers/printed-result";

vi.mock("../src/auth/operations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/auth/operations")>()),
  performLogin: vi.fn(),
  storeLegacyCredential: vi.fn(),
}));

const COMMANDS = {
  "auth login": authLoginCommand,
  "auth logout": authLogoutCommand,
  "auth whoami": authWhoamiCommand,
  "auth workspace list": authWorkspaceListCommand,
  "auth workspace use": authWorkspaceUseCommand,
  "auth workspace logout": authWorkspaceLogoutCommand,
};

const GROUPS = {
  auth: { brief: "Manage local authentication for the CLI" },
  "auth workspace": { brief: "Manage local workspace sessions" },
};

function tokenFor(
  workspaceId: string,
  claims: Readonly<Record<string, unknown>> = {},
): string {
  return mintTestJwt({ workspace_id: workspaceId, ...claims });
}

function credentialFor(
  workspaceId: string,
  user: { readonly id: string; readonly email: string } = {
    id: "usr_456",
    email: "bob@example.com",
  },
) {
  return {
    token: tokenFor(workspaceId, {
      sub: user.id,
      email: user.email,
    }),
    refreshToken: `refresh_${workspaceId}`,
    expiresAt: undefined,
  };
}

function record(
  workspaceId: string,
  workspaceName: string | undefined,
  user?: { readonly id: string; readonly email: string },
): SessionRecord {
  return {
    workspaceId,
    workspaceName,
    credential: credentialFor(workspaceId, user),
  };
}

/** ctx.api that never reaches the network: whoami's enrichment is
 *  best-effort, so an offline client leaves the identity unenriched. */
const OFFLINE_API = {
  GET: async () => {
    throw new Error("offline");
  },
} as unknown as ManagementApiClient;

function apiReturning(body: unknown): ManagementApiClient {
  return {
    GET: async () => ({ data: body, response: { status: 200 } }),
  } as unknown as ManagementApiClient;
}

/** The environment credential PRISMA_SERVICE_TOKEN supplies. One
 *  environment variable carries one bearer string, so it has no refresh
 *  token. */
function environmentCredentialFor(token: string): Credential {
  return { token, refreshToken: undefined, expiresAt: undefined };
}

function makeCli(spec?: {
  readonly sessions?: readonly SessionRecord[];
  readonly selectedWorkspaceId?: string;
  readonly environmentToken?: string;
  readonly client?: ManagementApiClient;
  readonly openUrl?: (url: string) => void;
}) {
  const sessions = spec?.sessions ?? [];
  const cli = createTestCli({
    commands: COMMANDS,
    groups: GROUPS,
    sessions,
    selectedWorkspaceId: spec?.selectedWorkspaceId,
    environmentCredential:
      spec?.environmentToken === undefined
        ? undefined
        : environmentCredentialFor(spec.environmentToken),
    managementApi: { client: spec?.client ?? OFFLINE_API },
    openUrl: spec?.openUrl,
    now: () => new Date(0),
  });
  if (cli.credentialManager !== undefined) {
    attachAccountMetadata(cli.credentialManager, sessions);
  }
  return cli;
}

function envelopeOf(result: { readonly envelope: Envelope | undefined }) {
  if (result.envelope === undefined) {
    throw new Error("expected an envelope");
  }
  return result.envelope;
}

function errorOf(result: { readonly envelope: Envelope | undefined }) {
  const envelope = envelopeOf(result);
  if (envelope.ok) {
    throw new Error("expected an errored envelope");
  }
  return envelope.error as unknown as Record<string, unknown>;
}

function resultOf(result: { readonly envelope: Envelope | undefined }) {
  const envelope = envelopeOf(result);
  if (!envelope.ok) {
    throw new Error("expected a completed envelope");
  }
  return envelope.result;
}

beforeEach(() => {
  vi.mocked(performLogin).mockReset();
  vi.mocked(storeLegacyCredential).mockReset();
});

describe("auth login", () => {
  it.each([
    undefined,
    "prisma-plugin",
  ] as const)("passes the explicit UI context (%s) without storing it in the session", async (uiContext) => {
    vi.mocked(performLogin).mockResolvedValue(credentialFor("plugin_test"));
    const cli = makeCli();
    const result = await cli.run([
      "auth",
      "login",
      ...(uiContext ? ["--ui-context", uiContext] : []),
      "--json",
    ]);

    expect(result.exitCode).toBe(0);
    expect(performLogin).toHaveBeenCalledWith(
      expect.any(Object),
      expect.any(AbortSignal),
      { uiContext, onVerificationUrl: expect.any(Function) },
    );
    expect(cli.credentialManager?.state().selectedWorkspaceId).toBe(
      "plugin_test",
    );
    expect(JSON.stringify(cli.credentialManager?.state())).not.toContain(
      "uiContext",
    );
    expect(JSON.stringify(resultOf(result))).not.toContain("uiContext");
  });

  it("under --json, prints the verification URL while it waits, then the result", async () => {
    vi.mocked(performLogin).mockImplementation(
      async (_env, _signal, options) => {
        options?.onVerificationUrl?.("https://auth.test.invalid/verify");
        return credentialFor("ws_1");
      },
    );
    const result = await makeCli().run(["auth", "login", "--json"]);

    expect(result.exitCode).toBe(0);
    const lines = result.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { kind?: string; url?: string });
    expect(lines[0]?.kind).toBe("start");
    expect(lines).toContainEqual(
      expect.objectContaining({
        kind: "endpoint",
        url: "https://auth.test.invalid/verify",
      }),
    );
    expect(lines.at(-1)).toMatchObject({
      kind: "result",
      envelope: { ok: true },
    });
  });

  it.each([
    ["unknown"],
    [],
  ])("rejects an invalid or missing UI context value before starting login: %j", async (...values) => {
    const result = await makeCli().run([
      "auth",
      "login",
      "--json",
      "--ui-context",
      ...values,
    ]);

    expect(result.exitCode).not.toBe(0);
    expect(performLogin).not.toHaveBeenCalled();
  });

  it("creates the session for the workspace the credential names", async () => {
    const credential = credentialFor("ws_1");
    vi.mocked(performLogin).mockResolvedValue(credential);
    const cli = makeCli();

    const result = await cli.run(["auth", "login", "--json"]);

    expect(result.exitCode).toBe(0);
    printedResult(result.stdout);
    expect(resultOf(result)).toEqual({
      workspace: { id: "ws_1" },
      user: {
        id: "usr_456",
        email: "bob@example.com",
      },
      environmentCredentialInForce: false,
    });
    const state = cli.credentialManager?.state();
    expect(state?.selectedWorkspaceId).toBe("ws_1");
    expect(state?.sessions.map((session) => session.workspaceId)).toEqual([
      "ws_1",
    ]);
  });

  it("no longer writes the minted credential into the legacy store", async () => {
    vi.mocked(performLogin).mockResolvedValue(credentialFor("ws_1"));

    await makeCli().run(["auth", "login", "--json"]);

    expect(vi.mocked(storeLegacyCredential)).not.toHaveBeenCalled();
  });

  it("declares the credential-manager capability", () => {
    expect(authLoginCommand.managesCredentials).toBe(true);
  });

  it("succeeds under an env override and states the env token stays in force", async () => {
    vi.mocked(performLogin).mockResolvedValue(credentialFor("ws_1"));
    const cli = makeCli({ environmentToken: tokenFor("ws_env") });

    const result = await cli.run(["auth", "login"], {
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("user:       bob@example.com");
    expect(result.stderr).toContain(
      "PRISMA_SERVICE_TOKEN supplies the credential in force",
    );
    expect(cli.credentialManager?.state().sessions).toHaveLength(1);
  });

  it("refuses a credential that names no workspace", async () => {
    vi.mocked(performLogin).mockResolvedValue({
      token: mintTestJwt({ sub: "usr_456" }),
      refreshToken: undefined,
      expiresAt: undefined,
    });
    const cli = makeCli();

    const result = await cli.run(["auth", "login", "--json"]);

    expect(result.exitCode).toBe(2);
    expect(errorOf(result).code).toBe("AUTH.LOGIN_WORKSPACE_UNKNOWN");
    expect(cli.credentialManager?.state().sessions).toEqual([]);
    expect(
      result.events.filter(
        (event) => event.kind === "step-finished" && event.outcome === "failed",
      ),
    ).toHaveLength(1);
  });
});

describe("auth logout", () => {
  it("ends every session and reports the count it ended", async () => {
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc"), record("ws_2", "Globex")],
      selectedWorkspaceId: "ws_1",
    });

    const result = await cli.run(["auth", "logout", "--json"]);

    expect(result.exitCode).toBe(0);
    printedResult(result.stdout);
    expect(resultOf(result)).toEqual({
      workspaces: [{ id: "ws_1" }, { id: "ws_2" }],
    });
    expect(cli.credentialManager?.state()).toEqual({
      sessions: [],
      selectedWorkspaceId: undefined,
    });
  });

  it("reports zero when there was nothing to end", async () => {
    const result = await makeCli().run(["auth", "logout", "--json"]);

    expect(result.exitCode).toBe(0);
    printedResult(result.stdout);
    expect(resultOf(result)).toEqual({ workspaces: [] });
  });

  /** Design §11.7 and §11.10 test 8. */
  it("clears the store under an env override and says the env token stays in force", async () => {
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc")],
      selectedWorkspaceId: "ws_1",
      environmentToken: tokenFor("ws_env"),
    });

    const result = await cli.run(["auth", "logout"], {
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(
      "PRISMA_SERVICE_TOKEN supplies the credential in force",
    );
    expect(cli.credentialManager?.state()).toEqual({
      sessions: [],
      selectedWorkspaceId: undefined,
    });
  });

  it("succeeds as a no-op under an env override with no stored sessions", async () => {
    const cli = makeCli({ environmentToken: tokenFor("ws_env") });

    const result = await cli.run(["auth", "logout", "--json"]);

    expect(result.exitCode).toBe(0);
    printedResult(result.stdout);
    expect(resultOf(result)).toEqual({ workspaces: [] });
  });
});

describe("auth whoami", () => {
  it("reports signed out with exit 0 and no manager capability", async () => {
    expect(authWhoamiCommand.managesCredentials).toBe(false);
    expect(authWhoamiCommand.needs.credentials).toBe(false);

    const result = await makeCli().run(["auth", "whoami", "--json"]);

    expect(result.exitCode).toBe(0);
    expect(resultOf(result)).toEqual({
      authenticated: false,
      verified: false,
      workspace: null,
      user: null,
      source: null,
      expiresAt: null,
    });
  });

  it("falls back offline to the identity the credential's own claims carry", async () => {
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc")],
      selectedWorkspaceId: "ws_1",
    });

    const result = await cli.run(["auth", "whoami", "--json"]);

    expect(result.exitCode).toBe(0);
    expect(resultOf(result)).toMatchObject({
      authenticated: true,
      workspace: { id: "ws_1", name: "Acme Inc" },
      user: { id: "usr_456", email: "bob@example.com" },
      source: "stored",
    });
  });

  it("lets the management API win over the claims where they disagree", async () => {
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc")],
      selectedWorkspaceId: "ws_1",
      client: apiReturning({
        data: {
          user: { id: "usr_456", email: "renamed@example.com", name: "Bob" },
        },
      }),
    });

    const result = await cli.run(["auth", "whoami", "--json"]);

    expect(resultOf(result)).toMatchObject({
      user: { id: "usr_456", email: "renamed@example.com" },
    });
  });

  it("notes the env override and reads its identity from the token's claims", async () => {
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc")],
      selectedWorkspaceId: "ws_1",
      environmentToken: tokenFor("ws_env", {
        sub: "usr_env",
        email: "ci@example.com",
      }),
    });

    const result = await cli.run(["auth", "whoami"], {
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("workspace\tws_env");
    expect(result.stdout).toContain(
      "environment variable\tPRISMA_SERVICE_TOKEN",
    );
    expect(result.stderr).toContain(
      "PRISMA_SERVICE_TOKEN supplies the credential in force",
    );
  });
});

describe("sessions held with none selected", () => {
  const needsCredentials = defineCommand({
    help: { summary: "Requires a signed-in session" },
    needs: { credentials: true },
    handler: async (_args, ctx) =>
      ok(
        ctx.present(
          { data: null },
          {
            human: () => [{ kind: "summary", status: "ok", text: "ran" }],
            stdout: () => [],
            json: () => null,
            next: () => [],
          },
        ),
      ),
  });

  const touchesApi = defineCommand({
    help: { summary: "Touches ctx.api" },
    handler: async (_args, ctx) => {
      await ctx.api.GET("/v1/me", {});
      return ok(
        ctx.present(
          { data: null },
          {
            human: () => [{ kind: "summary", status: "ok", text: "ran" }],
            stdout: () => [],
            json: () => null,
            next: () => [],
          },
        ),
      );
    },
  });

  it("raises one identical error from ctx.activeCredential, the needs check, and a bare ctx.api touch", async () => {
    const cli = createTestCli({
      commands: {
        "auth whoami": authWhoamiCommand,
        locked: needsCredentials,
        touch: touchesApi,
      },
      groups: GROUPS,
      sessions: [record("ws_1", "Acme Inc")],
      now: () => new Date(0),
    });

    const errors = [];
    for (const argv of [["auth", "whoami"], ["locked"], ["touch"]]) {
      // biome-ignore lint/performance/noAwaitInLoops: the three commands run through one CLI instance whose session state they share, and the assertions below compare errors[1] and errors[2] against errors[0].
      const run = await cli.run([...argv, "--json"]);
      expect(run.exitCode).toBe(2);
      errors.push(errorOf(run));
    }

    expect(errors[0]).toMatchObject({
      code: "CLI.CREDENTIALS_REQUIRED",
      summary: "No workspace session is current.",
      why: "You have workspace sessions but none is current.",
    });
    expect(errors[1]).toEqual(errors[0]);
    expect(errors[2]).toEqual(errors[0]);
  });
});

describe("auth workspace list", () => {
  it("lists the sessions with the current one marked, nameless rows by id", async () => {
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc"), record("ws_2", undefined)],
      selectedWorkspaceId: "ws_2",
    });

    const result = await cli.run(["auth", "workspace", "list"], {
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(
      "Acme Inc\tbob@example.com\tws_1\t\n" +
        "ws_2\tbob@example.com\tws_2\tcurrent\n",
    );
  });

  it("serializes the sessions and the current marker for json", async () => {
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc")],
      selectedWorkspaceId: "ws_1",
    });

    const result = await cli.run(["auth", "workspace", "list", "--json"]);

    printedResult(result.stdout);

    expect(resultOf(result)).toEqual({
      context: {},
      environmentCredentialInForce: false,
      currentWorkspace: { id: "ws_1", name: "Acme Inc" },
      items: [
        {
          workspace: { id: "ws_1", name: "Acme Inc" },
          user: {
            id: "usr_456",
            email: "bob@example.com",
          },
          current: true,
        },
      ],
      count: 1,
    });
  });

  it("leaves out the user when a legacy session token carries no user identity", async () => {
    const cli = makeCli({
      sessions: [
        {
          workspaceId: "ws_legacy",
          workspaceName: "Legacy workspace",
          credential: {
            token: tokenFor("ws_legacy"),
            refreshToken: "refresh_legacy",
            expiresAt: undefined,
          },
        },
      ],
      selectedWorkspaceId: "ws_legacy",
    });

    const result = await cli.run(["auth", "workspace", "list", "--json"]);

    printedResult(result.stdout);

    expect(resultOf(result)).toMatchObject({
      items: [{ workspace: { id: "ws_legacy" } }],
    });
    // What a script reads: the JSON on stdout, where an absent field is
    // left out.
    expect(printedResult(result.stdout).items[0]).not.toHaveProperty("user");
    expect(result.stdout).not.toContain("undefined");
  });

  it("states that the environment credential is in force", async () => {
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc")],
      selectedWorkspaceId: "ws_1",
      environmentToken: tokenFor("ws_env"),
    });

    const result = await cli.run(["auth", "workspace", "list", "--json"]);

    printedResult(result.stdout);

    expect(resultOf(result)).toMatchObject({
      environmentCredentialInForce: true,
      currentWorkspace: { id: "ws_1" },
    });
  });

  it("offers workspace authorization when there are no sessions", async () => {
    const result = await makeCli().run(["auth", "workspace", "list", "--json"]);

    expect(result.exitCode).toBe(0);
    expect(result.presented?.presentation.next).toEqual([
      {
        kind: "run-command",
        label: "Authorize a workspace",
        command: "prisma auth login",
      },
    ]);
  });

  it("distinguishes sessions from different users and offers no next action", async () => {
    const cli = makeCli({
      sessions: [
        record("ws_personal", "Personal workspace", {
          id: "usr_personal",
          email: "personal@example.com",
        }),
        record("ws_work", "Prisma DevRel", {
          id: "usr_work",
          email: "developer@prisma.io",
        }),
      ],
      selectedWorkspaceId: "ws_work",
    });

    const result = await cli.run(["auth", "workspace", "list", "--json"]);

    printedResult(result.stdout);

    expect(resultOf(result)).toMatchObject({
      currentWorkspace: { id: "ws_work" },
      items: [
        {
          workspace: { id: "ws_personal" },
          user: { id: "usr_personal", email: "personal@example.com" },
          current: false,
        },
        {
          workspace: { id: "ws_work" },
          user: { id: "usr_work", email: "developer@prisma.io" },
          current: true,
        },
      ],
    });
    expect(result.presented?.presentation.next).toEqual([]);
  });

  it("lists what the metadata lookup returns", async () => {
    const cli = makeCli({
      sessions: [record("ws_legacy", undefined)],
      selectedWorkspaceId: "ws_legacy",
    });
    const enrichSessions = vi.fn(async () => ({
      sessions: [
        {
          workspaceId: "ws_legacy",
          workspaceName: "Acme Inc",
          identity: { userId: "usr_1", email: "alice@example.com" },
          expiresAt: undefined,
        },
      ],
      selectedWorkspaceId: "ws_legacy",
    }));
    Object.assign(cli.credentialManager, { enrichSessions });

    const result = await cli.run(["auth", "workspace", "list", "--json"]);

    expect(enrichSessions).toHaveBeenCalledTimes(1);
    printedResult(result.stdout);
    expect(resultOf(result)).toMatchObject({
      items: [
        {
          workspace: { id: "ws_legacy", name: "Acme Inc" },
          user: { id: "usr_1", email: "alice@example.com" },
        },
      ],
    });
  });
});

describe("auth workspace use", () => {
  const twoSessions = [record("ws_1", "Acme Inc"), record("ws_2", "Globex")];

  it("prints the selected workspace id to a pipe", async () => {
    const cli = makeCli({ sessions: twoSessions, selectedWorkspaceId: "ws_1" });

    const result = await cli.run(["auth", "workspace", "use", "Globex"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("ws_2\n");
  });

  it("selects by workspace id", async () => {
    const cli = makeCli({ sessions: twoSessions, selectedWorkspaceId: "ws_1" });

    const result = await cli.run([
      "auth",
      "workspace",
      "use",
      "ws_2",
      "--json",
    ]);

    expect(result.exitCode).toBe(0);
    printedResult(result.stdout);
    expect(resultOf(result)).toEqual({
      workspace: { id: "ws_2", name: "Globex" },
      user: {
        id: "usr_456",
        email: "bob@example.com",
      },
      previousWorkspace: { id: "ws_1", name: "Acme Inc" },
    });
    expect(cli.credentialManager?.state().selectedWorkspaceId).toBe("ws_2");
  });

  it("selects by the workspace id with its wksp_ prefix", async () => {
    const cli = makeCli({ sessions: twoSessions, selectedWorkspaceId: "ws_1" });

    const result = await cli.run([
      "auth",
      "workspace",
      "use",
      "wksp_ws_2",
      "--json",
    ]);

    expect(result.exitCode).toBe(0);
    expect(resultOf(result)).toMatchObject({
      workspace: { id: "ws_2", name: "Globex" },
    });
    expect(cli.credentialManager?.state().selectedWorkspaceId).toBe("ws_2");
  });

  it("selects by workspace name, case-insensitively", async () => {
    const cli = makeCli({ sessions: twoSessions, selectedWorkspaceId: "ws_1" });

    const result = await cli.run([
      "auth",
      "workspace",
      "use",
      "globex",
      "--json",
    ]);

    expect(result.exitCode).toBe(0);
    expect(cli.credentialManager?.state().selectedWorkspaceId).toBe("ws_2");
  });

  it("switches to an explicit workspace without a network lookup", async () => {
    const cli = makeCli({ sessions: twoSessions, selectedWorkspaceId: "ws_1" });
    const enrichSessions = vi.fn(async () => {
      throw new Error("Metadata lookup must not block a local switch");
    });
    Object.assign(cli.credentialManager, { enrichSessions });

    const result = await cli.run([
      "auth",
      "workspace",
      "use",
      "Globex",
      "--json",
    ]);

    expect(result.exitCode).toBe(0);
    expect(cli.credentialManager?.state().selectedWorkspaceId).toBe("ws_2");
    expect(enrichSessions).not.toHaveBeenCalled();
  });

  it("looks metadata up when the workspace matches no stored name", async () => {
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc"), record("ws_legacy", undefined)],
      selectedWorkspaceId: "ws_1",
    });
    const enrichSessions = vi.fn(async () => {
      const stored = await cli.credentialManager?.sessions();
      return {
        selectedWorkspaceId: stored?.selectedWorkspaceId,
        sessions: (stored?.sessions ?? []).map((session) =>
          session.workspaceId === "ws_legacy"
            ? { ...session, workspaceName: "Globex" }
            : session,
        ),
      };
    });
    Object.assign(cli.credentialManager, { enrichSessions });

    const result = await cli.run([
      "auth",
      "workspace",
      "use",
      "Globex",
      "--json",
    ]);

    expect(result.exitCode).toBe(0);
    expect(enrichSessions).toHaveBeenCalledTimes(1);
    expect(cli.credentialManager?.state().selectedWorkspaceId).toBe(
      "ws_legacy",
    );
  });

  it("refuses an ambiguous name, listing the workspaces that matched", async () => {
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc"), record("ws_9", "Acme Inc")],
      selectedWorkspaceId: "ws_1",
    });

    const result = await cli.run([
      "auth",
      "workspace",
      "use",
      "Acme Inc",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);
    expect(errorOf(result)).toMatchObject({
      code: "AUTH.WORKSPACE_AMBIGUOUS",
      meta: { workspaceIds: ["ws_1", "ws_9"] },
    });
    expect(cli.credentialManager?.state().selectedWorkspaceId).toBe("ws_1");
  });

  it("never opens a browser for a workspace it has no session for", async () => {
    const openUrl = vi.fn();
    const cli = makeCli({ sessions: twoSessions, openUrl });

    const result = await cli.run([
      "auth",
      "workspace",
      "use",
      "ws_missing",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);
    expect(errorOf(result)).toMatchObject({
      code: "AUTH.NO_SESSION_FOR_WORKSPACE",
      summary: "You have no session for workspace 'ws_missing'.",
      nextActions: [
        {
          kind: "run-command",
          label: "Sign in and pick 'ws_missing' in the browser",
          command: "prisma auth login",
        },
      ],
    });
    expect(openUrl).not.toHaveBeenCalled();
  });

  /** Design §11.7 and §11.10 test 8. */
  it("switches under an env override and says the env token stays in force", async () => {
    const cli = makeCli({
      sessions: twoSessions,
      selectedWorkspaceId: "ws_1",
      environmentToken: tokenFor("ws_env"),
    });

    const result = await cli.run(["auth", "workspace", "use", "ws_2"], {
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(
      "PRISMA_SERVICE_TOKEN supplies the credential in force",
    );
    expect(cli.credentialManager?.state().selectedWorkspaceId).toBe("ws_2");
  });

  it("reports having nothing to select when no sessions are held", async () => {
    const result = await makeCli().run([
      "auth",
      "workspace",
      "use",
      "ws_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);
    expect(errorOf(result).code).toBe("AUTH.NO_WORKSPACE_SESSIONS");
  });
});

describe("auth workspace logout", () => {
  it("prints nothing to a pipe", async () => {
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc"), record("ws_2", "Globex")],
      selectedWorkspaceId: "ws_2",
    });

    const result = await cli.run(["auth", "workspace", "logout", "Acme Inc"]);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("");
  });

  it("ends the named session using local metadata without a network lookup", async () => {
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc"), record("ws_2", "Globex")],
      selectedWorkspaceId: "ws_2",
    });
    const enrichSessions = vi.fn(async () => {
      throw new Error("Metadata lookup must not block logout");
    });
    Object.assign(cli.credentialManager, { enrichSessions });

    const result = await cli.run([
      "auth",
      "workspace",
      "logout",
      "Acme Inc",
      "--json",
    ]);

    expect(result.exitCode).toBe(0);
    printedResult(result.stdout);
    expect(resultOf(result)).toEqual({
      workspace: { id: "ws_1", name: "Acme Inc" },
      user: {
        id: "usr_456",
        email: "bob@example.com",
      },
      wasCurrent: false,
    });
    expect(
      cli.credentialManager?.state().sessions.map((s) => s.workspaceId),
    ).toEqual(["ws_2"]);
    expect(enrichSessions).not.toHaveBeenCalled();
  });

  it("clears the current marker when the ended session was current", async () => {
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc")],
      selectedWorkspaceId: "ws_1",
    });

    const result = await cli.run([
      "auth",
      "workspace",
      "logout",
      "ws_1",
      "--json",
    ]);

    printedResult(result.stdout);

    expect(resultOf(result)).toMatchObject({ wasCurrent: true });
    expect(cli.credentialManager?.state()).toEqual({
      sessions: [],
      selectedWorkspaceId: undefined,
    });
  });

  it("ends the session named by the workspace id with its wksp_ prefix", async () => {
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc"), record("ws_2", "Globex")],
      selectedWorkspaceId: "ws_2",
    });

    const result = await cli.run([
      "auth",
      "workspace",
      "logout",
      "wksp_ws_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(0);
    expect(resultOf(result)).toMatchObject({
      workspace: { id: "ws_1", name: "Acme Inc" },
      wasCurrent: false,
    });
    expect(
      cli.credentialManager?.state().sessions.map((s) => s.workspaceId),
    ).toEqual(["ws_2"]);
  });

  it("raises the ruled error for a workspace it holds no session for", async () => {
    const result = await makeCli({ sessions: [record("ws_1", "Acme")] }).run([
      "auth",
      "workspace",
      "logout",
      "nope",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);
    expect(errorOf(result).code).toBe("AUTH.NO_SESSION_FOR_WORKSPACE");
  });

  /** Design §11.7 and §11.10 test 8. */
  it("ends the session under an env override and says the env token stays in force", async () => {
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc")],
      selectedWorkspaceId: "ws_1",
      environmentToken: tokenFor("ws_env"),
    });

    const result = await cli.run(["auth", "workspace", "logout", "ws_1"], {
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(
      "PRISMA_SERVICE_TOKEN supplies the credential in force",
    );
    expect(cli.credentialManager?.state().sessions).toEqual([]);
  });

  /** Design §11.10, test 6: the ref resolves, then another process
   *  removes the session before the write lands. Removal is idempotent,
   *  so the command still exits 0 rather than saying something untrue. */
  it("exits 0 when another process removed the session mid-command", async () => {
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc")],
      selectedWorkspaceId: "ws_1",
    });
    const manager = cli.credentialManager;
    const readSessions = manager.sessions.bind(manager);
    vi.spyOn(manager, "sessions").mockImplementation(async () => {
      const stored = await readSessions();
      manager.overwriteStoredState({
        sessions: [],
        selectedWorkspaceId: undefined,
      });
      return stored;
    });

    const result = await cli.run([
      "auth",
      "workspace",
      "logout",
      "ws_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(0);
    printedResult(result.stdout);
    expect(resultOf(result)).toEqual({
      workspace: { id: "ws_1", name: "Acme Inc" },
      user: {
        id: "usr_456",
        email: "bob@example.com",
      },
      wasCurrent: true,
    });
    expect(manager.state().sessions).toEqual([]);
  });
});

describe("the environment credential carries no refresh token", () => {
  let server: Server | undefined;
  const paths: string[] = [];

  afterEach(async () => {
    const running = server;
    server = undefined;
    paths.length = 0;
    if (running !== undefined) {
      await new Promise<void>((resolve) => running.close(() => resolve()));
    }
  });

  const touchesApi = defineCommand({
    help: { summary: "Issues one management API request" },
    handler: async (_args, ctx) => {
      await ctx.api.GET("/v1/me", {});
      return ok(
        ctx.present(
          { data: null },
          {
            human: () => [],
            stdout: () => [],
            json: () => null,
            next: () => [],
          },
        ),
      );
    },
  });

  async function cliAgainstA401Server() {
    server = createServer((request, response) => {
      paths.push(request.url ?? "");
      response.writeHead(401, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: "unauthorized" }));
    });
    await new Promise<void>((resolve) => {
      server?.listen(0, "127.0.0.1", () => resolve());
    });
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    return createTestCli({
      commands: { ...COMMANDS, probe: touchesApi },
      groups: GROUPS,
      environmentCredential: environmentCredentialFor(
        tokenFor("ws_env", { sub: "usr_env" }),
      ),
      managementApiClientConfig: {
        clientId: "test-client-id",
        redirectUri: `${baseUrl}/auth/callback`,
        apiBaseUrl: baseUrl,
        authBaseUrl: baseUrl,
      },
      now: () => new Date(0),
    });
  }

  it("does not reach the token endpoint when the API answers 401", async () => {
    const cli = await cliAgainstA401Server();

    const result = await cli.run(["probe", "--json"]);

    expect(result.exitCode).toBe(2);
    expect(errorOf(result).code).toBe("AUTH.SERVICE_TOKEN_REJECTED");
    expect(paths).toEqual(["/v1/me"]);
  });

  /** A refused env token is never reported as signed in, and signing
   *  in cannot fix it, so the rejection settles as itself. */
  it("settles the engine's rejection when the API refuses the env token", async () => {
    const cli = await cliAgainstA401Server();

    const result = await cli.run(["auth", "whoami", "--json"]);

    expect(result.exitCode).toBe(2);
    expect(errorOf(result).code).toBe("AUTH.SERVICE_TOKEN_REJECTED");
    expect(paths).toEqual(["/v1/me"]);
  });

  /** A host that accepts the connection and never answers is the case
   *  ctx.signal cannot cover — it only fires on Ctrl-C. Without its own
   *  deadline the enrichment would hold whoami for as long as the
   *  runtime's own timeouts allow, which on a CI runner behind a
   *  black-holing proxy is minutes. */
  it("gives up on an enrichment that never answers and reports the claims", async () => {
    server = createServer((request) => {
      paths.push(request.url ?? "");
      // Accept, then never respond.
    });
    await new Promise<void>((resolve) => {
      server?.listen(0, "127.0.0.1", () => resolve());
    });
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const cli = createTestCli({
      commands: COMMANDS,
      groups: GROUPS,
      environmentCredential: environmentCredentialFor(
        tokenFor("ws_env", { sub: "usr_env" }),
      ),
      managementApiClientConfig: {
        clientId: "test-client-id",
        redirectUri: `${baseUrl}/auth/callback`,
        apiBaseUrl: baseUrl,
        authBaseUrl: baseUrl,
      },
      now: () => new Date(0),
    });

    const startedAt = Date.now();
    const result = await cli.run(["auth", "whoami", "--json"]);
    const elapsed = Date.now() - startedAt;

    expect(result.exitCode).toBe(0);
    expect(resultOf(result)).toMatchObject({
      source: "environment",
      user: { id: "usr_env" },
    });
    expect(paths).toEqual(["/v1/me"]);
    expect(elapsed).toBeLessThan(10_000);
  }, 20_000);
});

describe("a blank service token is never an override", () => {
  for (const [name, token] of [
    ["blank", ""],
    ["whitespace", "   "],
  ] as const) {
    it(`fails auth workspace list with the blank-token error (${name})`, async () => {
      const cli = makeCli({
        sessions: [record("ws_1", "Acme Inc")],
        selectedWorkspaceId: "ws_1",
      });

      const result = await cli.run(["auth", "workspace", "list", "--json"], {
        env: { PRISMA_SERVICE_TOKEN: token },
      });

      expect(result.exitCode).toBe(2);
      expect(errorOf(result).code).toBe("AUTH.SERVICE_TOKEN_EMPTY");
      expect(result.stdout).not.toContain("supplies the credential in force");
      expect(result.stderr).not.toContain("supplies the credential in force");
    });

    it(`fails auth login with the blank-token error before the browser opens (${name})`, async () => {
      vi.mocked(performLogin).mockResolvedValue(credentialFor("ws_1"));
      const cli = makeCli();

      const result = await cli.run(["auth", "login", "--json"], {
        env: { PRISMA_SERVICE_TOKEN: token },
      });

      expect(result.exitCode).toBe(2);
      expect(errorOf(result).code).toBe("AUTH.SERVICE_TOKEN_EMPTY");
      expect(vi.mocked(performLogin)).not.toHaveBeenCalled();
      expect(cli.credentialManager?.state().sessions).toEqual([]);
    });
  }
});

describe("the shapes the commands hand back", () => {
  it("never lets token material reach the output", async () => {
    const secret = "refresh_ws_1";
    const cli = makeCli({
      sessions: [record("ws_1", "Acme Inc")],
      selectedWorkspaceId: "ws_1",
    });

    const runs = [
      await cli.run(["auth", "workspace", "list", "--json"]),
      await cli.run(["auth", "whoami", "--json"]),
    ];

    for (const run of runs) {
      expect(run.stdout).not.toContain(secret);
      expect(run.stderr).not.toContain(secret);
    }
  });
});
