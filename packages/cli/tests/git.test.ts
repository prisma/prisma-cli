import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Envelope, ManagementApiClient } from "@prisma/cli-engine";
import { createTestCli, mintTestJwt } from "@prisma/cli-engine/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readGitOriginRemote } from "../src/adapters/git";
import { gitConnectCommand } from "../src/commands/git/connect";
import { gitDisconnectCommand } from "../src/commands/git/disconnect";
import { printedResult } from "./helpers/printed-result";

vi.mock("../src/adapters/git", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/adapters/git")>()),
  readGitOriginRemote: vi.fn(),
}));

const readOrigin = vi.mocked(readGitOriginRemote);

const ACME_SESSION = {
  workspaceId: "ws_1",
  workspaceName: "Acme Inc",
  credential: {
    token: mintTestJwt({ sub: "usr_1", workspace_id: "ws_1" }),
    refreshToken: undefined,
    expiresAt: undefined,
  },
};

const PROJECTS = [
  {
    id: "proj_1",
    name: "Billing",
    workspace: { id: "wksp_ws_1", name: "Acme Inc" },
  },
];

const REPO_URL = "git@github.com:prisma/prisma-cli.git";

const SOURCE_REPOSITORY = {
  id: "srcrepo_1",
  repoId: 42,
  provider: "github" as const,
  repoFullName: "prisma/prisma-cli",
  defaultBranch: "main",
  isPrivate: false,
  status: "active" as const,
  installationId: "scm_1",
  createdAt: "2026-06-01T00:00:00.000Z",
  updatedAt: "2026-06-02T00:00:00.000Z",
};

const INSTALLATION = {
  id: "scm_1",
  type: "scm-installation" as const,
  url: "https://github.com/apps/prisma",
  provider: "github" as const,
  installationId: 7,
  accountId: 9,
  accountLogin: "prisma",
  accountType: "organization" as const,
  suspended: false,
  createdAt: "2026-05-01T00:00:00.000Z",
  updatedAt: "2026-05-01T00:00:00.000Z",
};

const SCM_REPOSITORY = {
  id: 42,
  type: "scm-repository" as const,
  fullName: "prisma/prisma-cli",
  defaultBranch: "main",
  isPrivate: false,
};

const INSTALL_URL = "https://github.com/apps/prisma/installations/new";

interface Call {
  readonly method: string;
  readonly path: string;
  readonly init: {
    params?: { path?: Record<string, string>; query?: Record<string, unknown> };
    body?: unknown;
  };
}

type Responder = (call: Call) => unknown;

interface GitClientSpec {
  readonly sourceRepositories?: unknown[];
  readonly installations?: unknown[];
  readonly repositories?: unknown[];
  readonly calls?: Call[];
  readonly routes?: Readonly<Record<string, Responder>>;
}

/** The generic fake answers unmatched POSTs with an empty object, so
 *  the install-intent call needs its own route. */
const INSTALL_INTENT_ROUTE = {
  "POST /v1/scm-installations/install-intents": () => ({
    data: { data: { installUrl: INSTALL_URL } },
  }),
};

function apiFailure(status: number, body?: unknown) {
  return {
    error: body ?? { error: { message: "boom" } },
    response: new Response(null, { status }),
  };
}

function gitClient(spec: GitClientSpec = {}): ManagementApiClient {
  const page = { hasMore: false, nextCursor: null };

  const routes: Record<string, Responder | undefined> = {
    "GET /v1/projects": () => ({ data: { data: PROJECTS } }),
    "GET /v1/source-repositories": () => ({
      data: { data: spec.sourceRepositories ?? [], pagination: page },
    }),
    "GET /v1/scm-installations": () => ({
      data: { data: spec.installations ?? [INSTALLATION], pagination: page },
    }),
    "GET /v1/scm-installations/{installationId}/repositories": () => ({
      data: { data: spec.repositories ?? [SCM_REPOSITORY], pagination: page },
    }),
    "POST /v1/source-repositories": () => ({
      data: { data: SOURCE_REPOSITORY },
    }),
    ...spec.routes,
  };

  const dispatch = (method: string, apiPath: string, init: Call["init"]) => {
    const call: Call = { method, path: apiPath, init: init ?? {} };
    spec.calls?.push(call);
    const route = routes[`${method} ${apiPath}`];
    return route ? route(call) : { data: { data: {} } };
  };

  return {
    GET: async (apiPath: string, init: Call["init"]) =>
      dispatch("GET", apiPath, init),
    POST: async (apiPath: string, init: Call["init"]) =>
      dispatch("POST", apiPath, init),
    PATCH: async (apiPath: string, init: Call["init"]) =>
      dispatch("PATCH", apiPath, init),
    DELETE: async (apiPath: string, init: Call["init"]) =>
      dispatch("DELETE", apiPath, init),
  } as unknown as ManagementApiClient;
}

/** A clock that moves a second every time it is read — what makes the
 *  install wait's timeout reachable without real waiting. */
function tickingClock(stepMs = 1000): () => Date {
  let reads = 0;
  return () => {
    reads += 1;
    return new Date(reads * stepMs);
  };
}

interface CliOptions {
  readonly signedIn?: boolean;
  readonly now?: () => Date;
  readonly delay?: (ms: number, signal: AbortSignal) => Promise<void>;
}

function makeCli(client: ManagementApiClient, options: CliOptions = {}) {
  const signedIn = options.signedIn ?? true;
  return createTestCli({
    commands: {
      "git connect": gitConnectCommand,
      "git disconnect": gitDisconnectCommand,
    },
    groups: {
      git: { brief: "Manage Git repository connections for a project" },
    },
    ...(signedIn
      ? {
          sessions: [ACME_SESSION],
          selectedWorkspaceId: ACME_SESSION.workspaceId,
        }
      : {}),
    managementApi: { client },
    now: options.now ?? (() => new Date(0)),
    ...(options.delay === undefined ? {} : { delay: options.delay }),
  });
}

/** Both git commands resolve the project from the local pin. */
async function pinnedCwd() {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "git-test-"));
  await mkdir(path.join(cwd, ".prisma"), { recursive: true });
  await writeFile(
    path.join(cwd, ".prisma", "local.json"),
    `${JSON.stringify({ workspaceId: "ws_1", projectId: "proj_1" }, null, 2)}\n`,
    "utf8",
  );
  return cwd;
}

/** Only the install wait needs a person. Cases that reach it say so;
 *  the rest run non-interactively, as a scripted caller would. */
const INTERACTIVE = { stdin: true, stdout: true };

function errorOf(run: { readonly envelope: Envelope | undefined }) {
  if (run.envelope === undefined || run.envelope.ok) {
    throw new Error("expected an errored envelope");
  }
  return run.envelope.error;
}

function blocks(presented: unknown) {
  const value = presented as
    | { presentation: { human: Array<{ kind: string }> } }
    | undefined;
  return value?.presentation.human ?? [];
}

beforeEach(() => {
  readOrigin.mockReset();
  readOrigin.mockResolvedValue(null);
});

describe("prisma git connect", () => {
  it("connects the repository named by the positional", async () => {
    const calls: Call[] = [];
    const result = await makeCli(gitClient({ calls })).run(
      ["git", "connect", REPO_URL],
      { cwd: await pinnedCwd(), isTty: INTERACTIVE },
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls.find(
        (call) =>
          call.method === "POST" && call.path === "/v1/source-repositories",
      )?.init.body,
    ).toEqual({
      projectId: "proj_1",
      provider: "github",
      providerRepositoryId: 42,
      installationId: "scm_1",
    });
    expect(blocks(result.presented)).toEqual([
      {
        kind: "summary",
        status: "ok",
        text: "Connecting Git to the resolved project.",
      },
      {
        kind: "fields",
        rows: [
          { label: "project", value: "Billing" },
          { label: "workspace", value: "Acme Inc" },
          { label: "repository", value: "prisma/prisma-cli" },
          { label: "status", value: "active" },
        ],
      },
      {
        kind: "list",
        items: [
          "GitHub branch automation is active for this project.",
          "Deploys run from the repository's GitHub Actions workflow (prisma/cloud-deploy-action), which must exist on each pushed branch; the platform does not build on push.",
        ],
      },
    ]);
  });

  it("returns the builder and the Prisma Builds next step in json mode", async () => {
    const result = await makeCli(
      gitClient({
        routes: {
          "POST /v1/source-repositories": () => ({
            data: { data: { ...SOURCE_REPOSITORY, builder: "prisma" } },
          }),
        },
      }),
    ).run(["git", "connect", REPO_URL, "--json"], {
      cwd: await pinnedCwd(),
      isTty: INTERACTIVE,
    });

    expect(result.exitCode).toBe(0);
    expect(result.envelope).toMatchObject({
      result: { repositoryConnection: { builder: "prisma" } },
    });
    expect(result.envelope?.nextActions).toEqual([
      {
        kind: "user-choice",
        label:
          "Push a commit to deploy it. If the repository has a workflow running prisma/cloud-deploy-action, remove it, or each push deploys twice.",
      },
    ]);
  });

  it("falls back to the origin remote when no url is passed", async () => {
    readOrigin.mockResolvedValue("https://github.com/prisma/prisma-cli");
    const cwd = await pinnedCwd();
    const result = await makeCli(gitClient()).run(["git", "connect"], {
      cwd,
      isTty: INTERACTIVE,
    });

    expect(result.exitCode).toBe(0);
    expect(readOrigin).toHaveBeenCalledWith(cwd, expect.anything());
    expect(result.presented?.data).toMatchObject({
      repositoryConnection: { repository: { fullName: "prisma/prisma-cli" } },
    });
  });

  it("errors when there is no url and no origin remote", async () => {
    const result = await makeCli(gitClient()).run(
      ["git", "connect", "--json"],
      { cwd: await pinnedCwd(), isTty: INTERACTIVE },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "GIT.REPO_URL_REQUIRED",
        summary: "Repository connection requires a GitHub repository URL",
        why: "No git-url was provided and the local repo does not have an origin remote.",
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Pass a GitHub repository URL, or add a GitHub origin remote and rerun prisma git connect.",
          },
          {
            kind: "run-command",
            command: "prisma git connect git@github.com:prisma/prisma-cli.git",
          },
        ],
      },
    });
  });

  it("rejects a url that is not a GitHub repository", async () => {
    const result = await makeCli(gitClient()).run(
      ["git", "connect", "git@gitlab.com:prisma/prisma-cli.git", "--json"],
      { cwd: await pinnedCwd(), isTty: INTERACTIVE },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "GIT.REPO_PROVIDER_UNSUPPORTED",
        summary: "Repository provider is not supported",
        why: "Repository connection supports GitHub repository URLs only.",
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Pass a GitHub repository URL such as git@github.com:prisma/prisma-cli.git.",
          },
          {
            kind: "run-command",
            command: "prisma git connect git@github.com:owner/repo.git",
          },
        ],
      },
    });
  });

  it("succeeds without mutating when the same repository is already connected", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      gitClient({ calls, sourceRepositories: [SOURCE_REPOSITORY] }),
    ).run(["git", "connect", "git@github.com:PRISMA/Prisma-CLI.git"], {
      cwd: await pinnedCwd(),
      isTty: INTERACTIVE,
    });

    expect(result.exitCode).toBe(0);
    expect(
      calls.some(
        (call) =>
          call.method === "POST" && call.path === "/v1/source-repositories",
      ),
    ).toBe(false);
    expect(result.presented?.data).toMatchObject({
      repositoryConnection: { id: "srcrepo_1" },
    });
  });

  it("refuses to connect a second repository", async () => {
    const result = await makeCli(
      gitClient({ sourceRepositories: [SOURCE_REPOSITORY] }),
    ).run(["git", "connect", "git@github.com:prisma/other.git", "--json"], {
      cwd: await pinnedCwd(),
      isTty: INTERACTIVE,
    });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "GIT.REPO_ALREADY_CONNECTED",
        summary: "Project already has a GitHub repository connected",
        why: "The resolved project is already connected to prisma/prisma-cli.",
        meta: { repository: "prisma/prisma-cli" },
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Disconnect the existing repository before connecting a different one.",
          },
          { kind: "run-command", command: "prisma git disconnect" },
        ],
      },
    });
  });

  it("gives up with GIT.REPO_INSTALLATION_REQUIRED when no installation appears", async () => {
    const result = await makeCli(
      gitClient({ installations: [], routes: { ...INSTALL_INTENT_ROUTE } }),
      { now: tickingClock() },
    ).run(["git", "connect", REPO_URL, "--json"], {
      cwd: await pinnedCwd(),
      isTty: INTERACTIVE,
      env: { PRISMA_CLI_GITHUB_INSTALL_TIMEOUT_MS: "5000" },
    });

    expect(result.exitCode).toBe(2);
    const error = errorOf(result);
    expect(error).toMatchObject({
      code: "GIT.REPO_INSTALLATION_REQUIRED",
      summary: "GitHub App installation required",
      why: "The selected workspace does not have a GitHub App installation that can be used to link prisma/prisma-cli.",
      nextActions: [
        {
          kind: "user-choice",
          label:
            "Finish installing the GitHub App in the browser, then rerun prisma git connect.",
        },
        { kind: "open-url", label: INSTALL_URL, url: INSTALL_URL },
        {
          kind: "run-command",
          command: "prisma git connect https://github.com/prisma/prisma-cli",
        },
      ],
    });
    expect(error.meta).toEqual({
      repository: "prisma/prisma-cli",
      installUrl: INSTALL_URL,
    });
  });

  it("gives up with GIT.REPO_NOT_ACCESSIBLE when an installation cannot see the repository", async () => {
    const result = await makeCli(
      gitClient({ repositories: [], routes: { ...INSTALL_INTENT_ROUTE } }),
      { now: tickingClock() },
    ).run(["git", "connect", REPO_URL, "--json"], {
      cwd: await pinnedCwd(),
      isTty: INTERACTIVE,
      env: { PRISMA_CLI_GITHUB_INSTALL_TIMEOUT_MS: "5000" },
    });

    expect(result.exitCode).toBe(2);
    const error = errorOf(result);
    expect(error).toMatchObject({
      code: "GIT.REPO_NOT_ACCESSIBLE",
      summary: "GitHub repository is not accessible",
      why: "The GitHub App installations connected to this workspace do not expose prisma/prisma-cli.",
      nextActions: [
        {
          kind: "user-choice",
          label:
            "Open the GitHub App installation URL, grant access to this repository, then rerun prisma git connect.",
        },
        { kind: "open-url", label: INSTALL_URL, url: INSTALL_URL },
        {
          kind: "run-command",
          command: "prisma git connect https://github.com/prisma/prisma-cli",
        },
      ],
    });
    expect(error.meta).toEqual({
      repository: "prisma/prisma-cli",
      installUrl: INSTALL_URL,
    });
  });

  it("announces the install URL once and connects when the poll finds the repository", async () => {
    const calls: Call[] = [];
    const intervals: number[] = [];
    let repositoryListCalls = 0;
    const result = await makeCli(
      gitClient({
        calls,
        routes: {
          ...INSTALL_INTENT_ROUTE,
          "GET /v1/scm-installations/{installationId}/repositories": () => {
            repositoryListCalls += 1;
            return {
              data: {
                data: repositoryListCalls > 2 ? [SCM_REPOSITORY] : [],
                pagination: { hasMore: false, nextCursor: null },
              },
            };
          },
        },
      }),
      {
        delay: async (ms) => {
          intervals.push(ms);
        },
      },
    ).run(["git", "connect", REPO_URL], {
      cwd: await pinnedCwd(),
      isTty: INTERACTIVE,
      env: { PRISMA_CLI_GITHUB_INSTALL_POLL_INTERVAL_MS: "1" },
    });

    expect(result.exitCode).toBe(0);
    expect(result.events).toEqual([
      {
        kind: "endpoint",
        name: "Waiting for GitHub App installation or repository access approval...",
        url: INSTALL_URL,
      },
    ]);
    expect(intervals).toEqual([1]);
    expect(repositoryListCalls).toBe(3);
    expect(
      calls.find(
        (call) =>
          call.method === "POST" && call.path === "/v1/source-repositories",
      )?.init.body,
    ).toMatchObject({ providerRepositoryId: 42, installationId: "scm_1" });
  });

  it("under --json, prints the install URL while it waits, then the result", async () => {
    let repositoryListCalls = 0;
    const result = await makeCli(
      gitClient({
        routes: {
          ...INSTALL_INTENT_ROUTE,
          "GET /v1/scm-installations/{installationId}/repositories": () => {
            repositoryListCalls += 1;
            return {
              data: {
                data: repositoryListCalls > 2 ? [SCM_REPOSITORY] : [],
                pagination: { hasMore: false, nextCursor: null },
              },
            };
          },
        },
      }),
    ).run(["git", "connect", REPO_URL, "--json"], {
      cwd: await pinnedCwd(),
      isTty: INTERACTIVE,
      env: { PRISMA_CLI_GITHUB_INSTALL_POLL_INTERVAL_MS: "1" },
    });

    expect(result.exitCode).toBe(0);
    const lines = result.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { kind?: string; url?: string });
    expect(lines[0]?.kind).toBe("start");
    expect(lines).toContainEqual(
      expect.objectContaining({ kind: "endpoint", url: INSTALL_URL }),
    );
    expect(lines.at(-1)).toMatchObject({
      kind: "result",
      envelope: { ok: true },
    });
  });

  it("stops polling at the configured timeout", async () => {
    let polls = 0;
    const intervals: number[] = [];
    const result = await makeCli(
      gitClient({
        installations: [],
        routes: {
          ...INSTALL_INTENT_ROUTE,
          "GET /v1/scm-installations": () => {
            polls += 1;
            return {
              data: {
                data: [],
                pagination: { hasMore: false, nextCursor: null },
              },
            };
          },
        },
      }),
      {
        now: tickingClock(),
        delay: async (ms) => {
          intervals.push(ms);
        },
      },
    ).run(["git", "connect", REPO_URL, "--json"], {
      cwd: await pinnedCwd(),
      isTty: INTERACTIVE,
      env: { PRISMA_CLI_GITHUB_INSTALL_TIMEOUT_MS: "5000" },
    });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "GIT.REPO_INSTALLATION_REQUIRED" },
    });
    // One pre-wait inspection plus a bounded number of polls: the loop
    // gave up on the 5s env timeout, not the 120s default.
    expect(polls).toBeGreaterThan(1);
    expect(polls).toBeLessThan(20);
    // No interval env var, so the loop asks for the legacy default.
    expect(new Set(intervals)).toEqual(new Set([2000]));
  });

  it("settles CLI.PROMPT_CANCELLED at exit 3 when the wait is interrupted", async () => {
    const controller = new AbortController();
    const result = await makeCli(
      gitClient({
        installations: [],
        routes: {
          ...INSTALL_INTENT_ROUTE,
          "GET /v1/scm-installations": () => ({
            data: {
              data: [],
              pagination: { hasMore: false, nextCursor: null },
            },
          }),
        },
      }),
      {
        now: tickingClock(),
        // Ctrl-C lands while the loop is sleeping between polls, which is
        // where the user spends the wait.
        delay: async () => {
          controller.abort();
        },
      },
    ).run(["git", "connect", REPO_URL, "--json"], {
      cwd: await pinnedCwd(),
      isTty: INTERACTIVE,
      abort: controller.signal,
    });

    expect(result.exitCode).toBe(3);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.PROMPT_CANCELLED" },
    });
  });

  it("settles CLI.ABORTED at exit 130 when the interrupt lands mid-request", async () => {
    const controller = new AbortController();
    const result = await makeCli(
      gitClient({
        installations: [],
        routes: {
          ...INSTALL_INTENT_ROUTE,
          // Ctrl-C during an in-flight poll request: the fetch aborts
          // rather than the sleep, so the abort leaves the SDK client and
          // not the engine's own wait loop.
          "GET /v1/scm-installations": () => {
            controller.abort();
            const aborted = new Error("This operation was aborted");
            aborted.name = "AbortError";
            throw aborted;
          },
        },
      }),
      { now: tickingClock() },
    ).run(["git", "connect", REPO_URL, "--json"], {
      cwd: await pinnedCwd(),
      isTty: INTERACTIVE,
      abort: controller.signal,
    });

    // Divergence 45: cancelling exits 3 while the wait sleeps and 130
    // when a request is in flight, which is what the legacy loop did.
    expect(result.exitCode).toBe(130);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.ABORTED" },
    });
  });

  it("maps a 409 on the connect call to the already-linked fix text", async () => {
    const result = await makeCli(
      gitClient({
        routes: { "POST /v1/source-repositories": () => apiFailure(409, {}) },
      }),
    ).run(["git", "connect", REPO_URL, "--json"], {
      cwd: await pinnedCwd(),
      isTty: INTERACTIVE,
    });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "GIT.REPO_CONNECTION_FAILED",
        summary: "Failed to connect GitHub repository",
        why: "The Management API returned status 409.",
        meta: { status: 409 },
        nextActions: [
          {
            kind: "user-choice",
            label:
              "This project or repository is already linked. Disconnect the old link first, then try again.",
          },
          { kind: "run-command", command: "prisma project show" },
        ],
      },
    });
  });

  it("returns the raw connection result in json mode", async () => {
    const result = await makeCli(gitClient()).run(
      ["git", "connect", REPO_URL, "--json"],
      { cwd: await pinnedCwd(), isTty: INTERACTIVE },
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "git.connect",
      result: {
        workspace: { id: "ws_1", name: "Acme Inc" },
        project: { id: "proj_1", name: "Billing" },
        resolution: { projectSource: "local-pin" },
        repositoryConnection: {
          id: "srcrepo_1",
          provider: "github",
          repoId: 42,
          repository: {
            owner: "prisma",
            name: "prisma-cli",
            fullName: "prisma/prisma-cli",
            url: "https://github.com/prisma/prisma-cli",
          },
          status: "active",
          builder: "github_actions",
          installation: { id: "scm_1", status: "connected" },
          automation: { branches: true, pullRequests: false, comments: false },
        },
      },
      nextActions: [
        {
          kind: "edit-file",
          label:
            "If the repository has no .github/workflows/prisma-deploy.yml yet, add one running prisma/cloud-deploy-action@v1 with `id-token: write`; a push of any branch that lacks the file deploys nothing.",
        },
        {
          kind: "open-url",
          label: "Workflow reference (prisma/cloud-deploy-action)",
          url: "https://github.com/prisma/cloud-deploy-action#readme",
        },
      ],
    });
  });

  it("connects non-interactively when nothing needs approving", async () => {
    const calls: Call[] = [];
    const result = await makeCli(gitClient({ calls })).run(
      ["git", "connect", REPO_URL, "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls.some(
        (call) =>
          call.method === "POST" && call.path.endsWith("source-repositories"),
      ),
    ).toBe(true);
  });

  it("fails a non-interactive run only once it needs the install wait", async () => {
    const result = await makeCli(
      gitClient({ installations: [], routes: { ...INSTALL_INTENT_ROUTE } }),
    ).run(["git", "connect", REPO_URL, "--json"], { cwd: await pinnedCwd() });

    expect(result.exitCode).toBe(2);
    // The engine's own refusal, raised by prompt.browserWait when it has
    // a person to wait for and no terminal to wait in. It names the
    // install URL, so a scripted caller can act on it.
    expect(errorOf(result).code).toBe("CLI.INTERACTION_REQUIRED");
    expect(errorOf(result).summary).toContain(INSTALL_URL);
  });

  it("requires credentials", async () => {
    const result = await makeCli(gitClient(), { signedIn: false }).run(
      ["git", "connect", REPO_URL, "--json"],
      { cwd: await pinnedCwd(), isTty: INTERACTIVE },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("prisma git disconnect", () => {
  it("disconnects the connected repository", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      gitClient({ calls, sourceRepositories: [SOURCE_REPOSITORY] }),
    ).run(["git", "disconnect"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(
      calls.find(
        (call) =>
          call.method === "DELETE" &&
          call.path === "/v1/source-repositories/{id}",
      )?.init.params?.path,
    ).toEqual({ id: "srcrepo_1" });
    expect(blocks(result.presented)).toEqual([
      {
        kind: "summary",
        status: "ok",
        text: "Disconnecting Git from the resolved project.",
      },
      {
        kind: "fields",
        rows: [
          { label: "project", value: "Billing" },
          { label: "workspace", value: "Acme Inc" },
          { label: "repository", value: "prisma/prisma-cli" },
        ],
      },
      {
        kind: "list",
        items: [
          "GitHub branch automation is no longer active for this project.",
        ],
      },
    ]);
  });

  it("errors when nothing is connected", async () => {
    const result = await makeCli(gitClient()).run(
      ["git", "disconnect", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "GIT.REPO_NOT_CONNECTED",
        summary: "No GitHub repository connected",
        why: "The resolved project does not have an active GitHub repository connection.",
        nextActions: [
          {
            kind: "user-choice",
            label: "Run prisma git connect before disconnecting.",
          },
          { kind: "run-command", command: "prisma git connect" },
        ],
      },
    });
  });

  it("maps a failed delete to GIT.REPO_CONNECTION_FAILED", async () => {
    const result = await makeCli(
      gitClient({
        sourceRepositories: [SOURCE_REPOSITORY],
        routes: {
          "DELETE /v1/source-repositories/{id}": () =>
            apiFailure(422, { error: { message: "Still building." } }),
        },
      }),
    ).run(["git", "disconnect", "--json"], { cwd: await pinnedCwd() });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "GIT.REPO_CONNECTION_FAILED",
        summary: "Failed to disconnect GitHub repository",
        why: "Still building.",
        meta: { status: 422 },
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Make sure the GitHub App installation has access to this repository.",
          },
          { kind: "run-command", command: "prisma project show" },
        ],
      },
    });
  });

  it("reports a forbidden delete as a connection failure carrying the status", async () => {
    const result = await makeCli(
      gitClient({
        sourceRepositories: [SOURCE_REPOSITORY],
        routes: {
          "DELETE /v1/source-repositories/{id}": () => apiFailure(403, {}),
        },
      }),
    ).run(["git", "disconnect", "--json"], { cwd: await pinnedCwd() });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "GIT.REPO_CONNECTION_FAILED",
        summary: "Failed to disconnect GitHub repository",
        why: "The Management API rejected the request as unauthorized (HTTP 403).",
        meta: { status: 403 },
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Sign in again with prisma auth login, then rerun the command.",
          },
          {
            kind: "run-command",
            label: "prisma auth login",
            command: "prisma auth login",
          },
        ],
      },
    });
  });

  it("falls back to the log-level fix text on a status with no variant", async () => {
    const result = await makeCli(
      gitClient({
        sourceRepositories: [SOURCE_REPOSITORY],
        routes: {
          "DELETE /v1/source-repositories/{id}": () =>
            apiFailure(500, { error: { message: "Backend exploded." } }),
        },
      }),
    ).run(["git", "disconnect", "--json"], { cwd: await pinnedCwd() });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "GIT.REPO_CONNECTION_FAILED",
        why: "The Management API failed with status 500, for reasons we are not sure about. You can try again, or contact support.",
        meta: { status: 500 },
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Re-run with --log-level verbose for the underlying API response details.",
          },
          { kind: "run-command", command: "prisma project show" },
        ],
      },
    });
  });

  it("returns the removed connection in json mode", async () => {
    const result = await makeCli(
      gitClient({ sourceRepositories: [SOURCE_REPOSITORY] }),
    ).run(["git", "disconnect", "--json"], { cwd: await pinnedCwd() });

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "git.disconnect",
      result: {
        workspace: { id: "ws_1", name: "Acme Inc" },
        project: { id: "proj_1", name: "Billing" },
        repositoryConnection: {
          id: "srcrepo_1",
          repository: { fullName: "prisma/prisma-cli" },
        },
      },
      nextActions: [],
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(gitClient(), { signedIn: false }).run(
      ["git", "disconnect", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});
