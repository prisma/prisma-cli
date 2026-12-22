import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ManagementApiClient } from "@prisma/cli-engine";
import { createTestCli, mintTestJwt } from "@prisma/cli-engine/testing";
import { parse as parseDotenv } from "dotenv";
import { describe, expect, it } from "vitest";
import { bucketCreateCommand } from "../src/commands/bucket/create";
import { bucketDeleteCommand } from "../src/commands/bucket/delete";
import { bucketKeyCreateCommand } from "../src/commands/bucket/key-create";
import { bucketKeyDeleteCommand } from "../src/commands/bucket/key-delete";
import { bucketKeyListCommand } from "../src/commands/bucket/key-list";
import { bucketListCommand } from "../src/commands/bucket/list";
import {
  type AddressFixture,
  addressListing,
} from "./helpers/fake-address-api";
import { printedResult } from "./helpers/printed-result";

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

const BUCKET_ONE = {
  id: "bkt_1",
  name: "assets",
  status: "ready",
  branchId: "main",
  createdAt: "2026-06-01T00:00:00.000Z",
};

const BUCKET_TWO = {
  id: "bkt_2",
  name: "uploads",
  status: "creating",
  branchId: null,
  createdAt: "2026-06-02T00:00:00.000Z",
};

const KEY_ONE = {
  id: "bkey_1",
  name: "ci-key",
  role: "read_write" as const,
  valueHint: "AKIA…9Z",
  createdAt: "2026-06-03T00:00:00.000Z",
};

interface Call {
  readonly method: string;
  readonly path: string;
  readonly init: {
    params?: { path?: Record<string, string>; query?: Record<string, unknown> };
    body?: unknown;
  };
}

type Responder = (call: Call) => unknown;

interface BucketClientSpec {
  readonly buckets?: unknown[];
  readonly keys?: unknown[];
  readonly projects?: unknown[];
  readonly calls?: Call[];
  readonly routes?: Readonly<Record<string, Responder>>;
}

function apiFailure(status: number, body?: unknown) {
  return {
    error: body ?? { error: { message: "boom" } },
    response: new Response(null, { status }),
  };
}

function bucketClient(spec: BucketClientSpec = {}): ManagementApiClient {
  const page = { hasMore: false, nextCursor: null };

  const dispatch = (method: string, apiPath: string, init: Call["init"]) => {
    const call: Call = { method, path: apiPath, init: init ?? {} };
    spec.calls?.push(call);
    const route = spec.routes?.[`${method} ${apiPath}`];
    if (route) {
      return route(call);
    }

    if (method === "GET" && apiPath === "/v1/projects") {
      return { data: { data: spec.projects ?? PROJECTS } };
    }
    if (method === "GET" && apiPath === "/v1/buckets") {
      return {
        data: {
          data: spec.buckets ?? [BUCKET_ONE, BUCKET_TWO],
          pagination: page,
        },
      };
    }
    if (method === "GET" && apiPath === "/v1/buckets/{bucketId}/keys") {
      return { data: { data: spec.keys ?? [KEY_ONE], pagination: page } };
    }
    return { data: { data: {} } };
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

function makeCli(client: ManagementApiClient, signedIn = true) {
  return createTestCli({
    commands: {
      "bucket list": bucketListCommand,
      "bucket create": bucketCreateCommand,
      "bucket delete": bucketDeleteCommand,
      "bucket key list": bucketKeyListCommand,
      "bucket key create": bucketKeyCreateCommand,
      "bucket key delete": bucketKeyDeleteCommand,
    },
    groups: {
      bucket: { brief: "Manage object-store buckets for a project" },
      "bucket key": { brief: "Manage access keys for an object-store bucket" },
    },
    ...(signedIn
      ? {
          sessions: [ACME_SESSION],
          selectedWorkspaceId: ACME_SESSION.workspaceId,
        }
      : {}),
    managementApi: { client },
    now: () => new Date(0),
  });
}

/** `bucket list` and `bucket create` resolve the project from the local
 *  pin, so their runs need a pinned directory. */
async function pinnedCwd() {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "bucket-test-"));
  await mkdir(path.join(cwd, ".prisma"), { recursive: true });
  await writeFile(
    path.join(cwd, ".prisma", "local.json"),
    `${JSON.stringify({ workspaceId: "ws_1", projectId: "proj_1" }, null, 2)}\n`,
    "utf8",
  );
  return cwd;
}

function unpinnedCwd() {
  return mkdtemp(path.join(os.tmpdir(), "bucket-unpinned-"));
}

function blocks(presented: unknown) {
  const value = presented as
    | { presentation: { human: Array<{ kind: string }> } }
    | undefined;
  return value?.presentation.human ?? [];
}

describe("prisma bucket list", () => {
  it("lists the project's buckets", async () => {
    const result = await makeCli(bucketClient()).run(["bucket", "list"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(blocks(result.presented)).toEqual([
      {
        kind: "summary",
        status: "info",
        text: "Listing object-store buckets for the resolved project.",
      },
      { kind: "fields", rows: [{ label: "project", value: "Billing" }] },
      {
        kind: "table",
        columns: ["Name", "Id", "Status", "Branch", "Created"],
        rows: [
          ["assets", "bkt_1", "ready", "main", "2026-06-01T00:00:00.000Z"],
          [
            "uploads",
            "bkt_2",
            "creating",
            "unscoped",
            "2026-06-02T00:00:00.000Z",
          ],
        ],
      },
    ]);
    // stdout carries the values, not the table's "unscoped" placeholder.
    expect(result.presented?.presentation.stdout).toEqual([
      "assets\tbkt_1\tready\tmain\t2026-06-01T00:00:00.000Z",
      "uploads\tbkt_2\tcreating\t\t2026-06-02T00:00:00.000Z",
    ]);
  });

  it("renders an empty-state list block", async () => {
    const result = await makeCli(bucketClient({ buckets: [] })).run(
      ["bucket", "list"],
      { cwd: await pinnedCwd(), isTty: { stdout: true } },
    );

    expect(blocks(result.presented)).toContainEqual({
      kind: "summary",
      status: "info",
      text: "No buckets found.",
    });
    expect(result.presented?.presentation.stdout).toEqual([]);
  });

  it("passes --branch through to the list query", async () => {
    const calls: Call[] = [];
    const result = await makeCli(bucketClient({ calls })).run(
      ["bucket", "list", "--branch", "preview"],
      { cwd: await pinnedCwd(), isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls.find((call) => call.path === "/v1/buckets")?.init.params?.query,
    ).toMatchObject({ projectId: "proj_1", branchGitName: "preview" });
    expect(
      blocks(result.presented).find((block) => block.kind === "fields"),
    ).toEqual({
      kind: "fields",
      rows: [
        { label: "project", value: "Billing" },
        { label: "branch", value: "preview" },
      ],
    });
  });

  it("maps an unbound directory to PROJECT.SETUP_REQUIRED", async () => {
    const result = await makeCli(bucketClient()).run(
      ["bucket", "list", "--json"],
      { cwd: await unpinnedCwd() },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "PROJECT.SETUP_REQUIRED",
        summary: "Choose a Project before running this command",
        why: "This directory is not linked to a Prisma Project, and prisma bucket list will not choose one from package or directory names.",
      },
    });
  });

  it("serializes the legacy list envelope in json mode", async () => {
    const result = await makeCli(bucketClient()).run(
      ["bucket", "list", "--json"],
      { cwd: await pinnedCwd() },
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "bucket.list",
      result: {
        context: { project: { id: "proj_1", name: "Billing" } },
        items: [
          {
            name: "assets",
            id: "bkt_1",
            status: "ready",
            branch: { id: "main" },
          },
          { name: "uploads", id: "bkt_2", status: "creating" },
        ],
        count: 2,
      },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(bucketClient(), false).run([
      "bucket",
      "list",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("prisma bucket create", () => {
  it("creates a named bucket", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      bucketClient({
        calls,
        routes: { "POST /v1/buckets": () => ({ data: { data: BUCKET_ONE } }) },
      }),
    ).run(["bucket", "create", "--name", "assets", "--branch", "main"], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(
      calls.find(
        (call) => call.method === "POST" && call.path === "/v1/buckets",
      )?.init.body,
    ).toEqual({
      projectId: "proj_1",
      name: "assets",
      branchGitName: "main",
    });
    expect(blocks(result.presented)).toEqual([
      {
        kind: "summary",
        status: "ok",
        text: 'Created bucket "assets" in Billing / main.',
      },
    ]);
    expect(result.presented?.presentation.stdout).toEqual(["bkt_1"]);
  });

  it("lets the server name the bucket when --name is blank", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      bucketClient({
        calls,
        routes: { "POST /v1/buckets": () => ({ data: { data: BUCKET_TWO } }) },
      }),
    ).run(["bucket", "create", "--name", "   "], {
      cwd: await pinnedCwd(),
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(
      calls.find(
        (call) => call.method === "POST" && call.path === "/v1/buckets",
      )?.init.body,
    ).toEqual({ projectId: "proj_1" });
    expect(blocks(result.presented)).toEqual([
      {
        kind: "summary",
        status: "ok",
        text: 'Created bucket "uploads" in Billing.',
      },
    ]);
  });

  it("reports a 5xx answer as BUCKET.API_ERROR with its status only, and nothing from the answer", async () => {
    const result = await makeCli(
      bucketClient({
        routes: {
          "POST /v1/buckets": () =>
            apiFailure(500, {
              error: { code: "internalError", message: "Backend exploded." },
            }),
        },
      }),
    ).run(["bucket", "create", "--json"], { cwd: await pinnedCwd() });

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "BUCKET.API_ERROR",
        summary: "Failed to create bucket",
        why: "The Management API failed with status 500, for reasons we are not sure about. You can try again, or contact support.",
        meta: { status: 500 },
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Re-run with --log-level verbose for the underlying API response details.",
          },
        ],
      },
    });
  });

  it("returns the create result in json mode", async () => {
    const result = await makeCli(
      bucketClient({
        routes: { "POST /v1/buckets": () => ({ data: { data: BUCKET_ONE } }) },
      }),
    ).run(["bucket", "create", "--json"], { cwd: await pinnedCwd() });

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "bucket.create",
      result: {
        project: { id: "proj_1", name: "Billing" },
        bucket: { id: "bkt_1", name: "assets" },
      },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(bucketClient(), false).run([
      "bucket",
      "create",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("prisma bucket delete", () => {
  it("deletes the bucket", async () => {
    const calls: Call[] = [];
    const result = await makeCli(bucketClient({ calls })).run(
      ["bucket", "delete", "bkt_1", "--confirm", "bkt_1"],
      { isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls.some(
        (call) =>
          call.method === "DELETE" && call.path === "/v1/buckets/{bucketId}",
      ),
    ).toBe(true);
    expect(blocks(result.presented)).toEqual([
      { kind: "summary", status: "ok", text: "Deleting object-store bucket." },
      { kind: "fields", rows: [{ label: "bucket", value: "bkt_1" }] },
      {
        kind: "list",
        items: ["Bucket and all its access keys were removed."],
      },
    ]);
  });

  it("rejects a blank bucket id", async () => {
    const result = await makeCli(bucketClient()).run(
      ["bucket", "delete", "   ", "--json"],
      {},
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "BUCKET.ID_REQUIRED",
        summary: "Bucket id required",
        why: "Bucket deletion needs a bucket id.",
        nextActions: [
          { kind: "user-choice", label: "Pass the bucket id to delete." },
          { kind: "run-command", command: "prisma bucket list" },
        ],
      },
    });
  });

  it("refuses to delete without consent in a non-interactive run", async () => {
    const result = await makeCli(bucketClient()).run(
      ["bucket", "delete", "bkt_1", "--json"],
      {},
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
  });

  it("refuses to delete when --yes stands in for consent", async () => {
    const result = await makeCli(bucketClient()).run(
      ["bucket", "delete", "bkt_1", "--yes", "--json"],
      {},
    );

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
  });

  it("deletes when the typed answer is the bucket id", async () => {
    const result = await makeCli(bucketClient()).run(
      ["bucket", "delete", "bkt_1"],
      { answers: ["bkt_1"], isTty: { stdin: true, stdout: true } },
    );

    expect(result.exitCode).toBe(0);
  });

  it("fails when the typed answer is not the bucket id", async () => {
    const result = await makeCli(bucketClient()).run(
      ["bucket", "delete", "bkt_1", "--json"],
      { answers: ["bkt_2"], isTty: { stdin: true, stdout: true } },
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.PROMPT_INVALID" },
    });
  });

  it("exits 3 when the consent prompt is cancelled", async () => {
    const result = await makeCli(bucketClient()).run(
      ["bucket", "delete", "bkt_1", "--json"],
      { stdin: "", isTty: { stdin: true, stdout: true } },
    );

    expect(result.exitCode).toBe(3);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.PROMPT_CANCELLED" },
    });
  });

  it("reports an API failure as BUCKET.API_ERROR with the API code in meta", async () => {
    const result = await makeCli(
      bucketClient({
        routes: {
          "DELETE /v1/buckets/{bucketId}": () =>
            apiFailure(404, { error: { code: "notFound" } }),
        },
      }),
    ).run(["bucket", "delete", "bkt_1", "--confirm", "bkt_1", "--json"], {});

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "BUCKET.API_ERROR",
        summary: "Failed to delete bucket",
        meta: { status: 404, apiCode: "notFound" },
      },
    });
  });

  it("returns the deleted bucket id in json mode", async () => {
    const result = await makeCli(bucketClient()).run(
      ["bucket", "delete", "bkt_1", "--confirm", "bkt_1", "--json"],
      {},
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "bucket.delete",
      result: { bucket: { id: "bkt_1" } },
      nextActions: [],
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(bucketClient(), false).run([
      "bucket",
      "delete",
      "bkt_1",
      "--confirm",
      "bkt_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("prisma bucket key list", () => {
  it("lists the bucket's access keys", async () => {
    const result = await makeCli(bucketClient()).run(
      ["bucket", "key", "list", "bkt_1"],
      { isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(blocks(result.presented)).toEqual([
      {
        kind: "summary",
        status: "info",
        text: "Listing access keys for bucket.",
      },
      { kind: "fields", rows: [{ label: "bucket", value: "bkt_1" }] },
      {
        kind: "table",
        columns: ["Name", "Id", "Role", "Hint", "Created"],
        rows: [
          [
            "ci-key",
            "bkey_1",
            "read_write",
            "AKIA…9Z",
            "2026-06-03T00:00:00.000Z",
          ],
        ],
      },
    ]);
    expect(result.presented?.presentation.stdout).toEqual([
      "ci-key\tbkey_1\tread_write\tAKIA…9Z\t2026-06-03T00:00:00.000Z",
    ]);
  });

  it("renders an empty-state list block", async () => {
    const result = await makeCli(bucketClient({ keys: [] })).run(
      ["bucket", "key", "list", "bkt_1"],
      { isTty: { stdout: true } },
    );

    expect(blocks(result.presented)).toContainEqual({
      kind: "summary",
      status: "info",
      text: "No keys found.",
    });
  });

  it("rejects a blank bucket id", async () => {
    const result = await makeCli(bucketClient()).run(
      ["bucket", "key", "list", "  ", "--json"],
      {},
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "BUCKET.ID_REQUIRED",
        summary: "Bucket id required",
        why: "Bucket key listing needs a bucket id.",
        nextActions: [
          { kind: "user-choice", label: "Pass the bucket id." },
          { kind: "run-command", command: "prisma bucket list" },
        ],
      },
    });
  });

  it("serializes the legacy key-list envelope in json mode", async () => {
    const result = await makeCli(bucketClient()).run(
      ["bucket", "key", "list", "bkt_1", "--json"],
      {},
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "bucket.key.list",
      result: {
        context: { bucket: { id: "bkt_1" } },
        items: [{ name: "ci-key", id: "bkey_1", role: "read_write" }],
        count: 1,
      },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(bucketClient(), false).run([
      "bucket",
      "key",
      "list",
      "bkt_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

const CREATED_KEY = {
  ...KEY_ONE,
  secretAccessKey: "s3cr3t",
  accessKeyId: "AKIAEXAMPLE",
  endpoint: "https://s3.prisma.io",
  bucketName: "assets",
};

describe("prisma bucket key create", () => {
  it("prints the credentials on stdout and masks the secrets in the card", async () => {
    const result = await makeCli(
      bucketClient({
        routes: {
          "POST /v1/buckets/{bucketId}/keys": () => ({
            data: { data: CREATED_KEY },
          }),
        },
      }),
    ).run(["bucket", "key", "create", "bkt_1", "--name", "ci-key"], {
      isTty: { stdout: true },
    });

    expect(result.exitCode).toBe(0);
    expect(result.presented?.presentation.stdout).toEqual([
      "S3_ENDPOINT=https://s3.prisma.io",
      "S3_ACCESS_KEY_ID=AKIAEXAMPLE",
      "S3_SECRET_ACCESS_KEY=s3cr3t",
      "S3_BUCKET=assets",
    ]);
    expect(blocks(result.presented)).toEqual([
      {
        kind: "summary",
        status: "ok",
        text: 'Created key "ci-key" for bucket "assets".',
      },
      {
        kind: "list",
        items: [
          "The credentials below are shown once — copy them now.",
          "Set these environment variables to use this bucket:",
        ],
      },
      {
        kind: "fields",
        rows: [
          { label: "S3_ENDPOINT", value: "https://s3.prisma.io" },
          { label: "S3_ACCESS_KEY_ID", value: "AKIAEXAMPLE" },
          { label: "S3_SECRET_ACCESS_KEY", value: "s3cr3t" },
          { label: "S3_BUCKET", value: "assets" },
        ],
      },
    ]);
  });

  it("sends read_write when --role is omitted", async () => {
    const calls: Call[] = [];
    const result = await makeCli(
      bucketClient({
        calls,
        routes: {
          "POST /v1/buckets/{bucketId}/keys": () => ({
            data: { data: CREATED_KEY },
          }),
        },
      }),
    ).run(["bucket", "key", "create", "bkt_1"], {});

    expect(result.exitCode).toBe(0);
    expect(
      calls.find((call) => call.path === "/v1/buckets/{bucketId}/keys")?.init
        .body,
    ).toEqual({ role: "read_write" });
  });

  it("rejects a blank bucket id", async () => {
    const result = await makeCli(bucketClient()).run(
      ["bucket", "key", "create", " ", "--json"],
      {},
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "BUCKET.ID_REQUIRED",
        summary: "Bucket id required",
        why: "Bucket key creation needs a bucket id.",
      },
    });
  });

  it("maps a credential-less create response to BUCKET.KEY_SECRET_MISSING", async () => {
    const result = await makeCli(
      bucketClient({
        routes: {
          "POST /v1/buckets/{bucketId}/keys": () => ({
            data: { data: KEY_ONE },
          }),
        },
      }),
    ).run(["bucket", "key", "create", "bkt_1", "--json"], {});

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "BUCKET.KEY_SECRET_MISSING",
        summary: "Created bucket key did not return credentials",
        why: "Bucket key credentials are one-time-view secrets, but the Management API did not include them in this create response.",
        nextActions: [
          {
            kind: "user-choice",
            label:
              "Create another bucket key and store the returned credentials immediately.",
          },
          {
            kind: "run-command",
            command: "prisma bucket key create bkt_1",
          },
        ],
      },
    });
  });

  it("carries the credentials in the json envelope", async () => {
    const result = await makeCli(
      bucketClient({
        routes: {
          "POST /v1/buckets/{bucketId}/keys": () => ({
            data: { data: CREATED_KEY },
          }),
        },
      }),
    ).run(["bucket", "key", "create", "bkt_1", "--json"], {});

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "bucket.key.create",
      result: {
        bucket: { id: "bkt_1", name: "assets" },
        key: { id: "bkey_1", name: "ci-key" },
        secretAccessKey: "s3cr3t",
        accessKeyId: "AKIAEXAMPLE",
        endpoint: "https://s3.prisma.io",
      },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(bucketClient(), false).run([
      "bucket",
      "key",
      "create",
      "bkt_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("prisma bucket key delete", () => {
  it("deletes the access key", async () => {
    const calls: Call[] = [];
    const result = await makeCli(bucketClient({ calls })).run(
      ["bucket", "key", "delete", "bkt_1", "bkey_1", "--confirm", "bkey_1"],
      { isTty: { stdout: true } },
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls.some(
        (call) =>
          call.method === "DELETE" &&
          call.path === "/v1/buckets/{bucketId}/keys/{keyId}",
      ),
    ).toBe(true);
    expect(blocks(result.presented)).toEqual([
      { kind: "summary", status: "ok", text: "Deleting bucket access key." },
      { kind: "fields", rows: [{ label: "key", value: "bkey_1" }] },
      { kind: "list", items: ["The access key was revoked and removed."] },
    ]);
  });

  it.each([
    ["  ", "bkey_1"],
    ["  ", "  "],
  ])("rejects a blank bucket id (%s, %s) as BUCKET.ID_REQUIRED", async (bucketId, keyId) => {
    const result = await makeCli(bucketClient()).run(
      ["bucket", "key", "delete", bucketId, keyId, "--json"],
      {},
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "BUCKET.ID_REQUIRED",
        summary: "Bucket id required",
        why: "Bucket key deletion needs a bucket id.",
        nextActions: [
          { kind: "user-choice", label: "Pass the bucket id." },
          { kind: "run-command", command: "prisma bucket list" },
        ],
      },
    });
  });

  it("rejects a blank key id as BUCKET.KEY_ID_REQUIRED", async () => {
    const result = await makeCli(bucketClient()).run(
      ["bucket", "key", "delete", "bkt_1", "  ", "--json"],
      {},
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "BUCKET.KEY_ID_REQUIRED",
        summary: "Key id required",
        why: "Bucket key deletion needs a key id.",
        nextActions: [
          { kind: "user-choice", label: "Pass the key id to delete." },
          { kind: "run-command", command: "prisma bucket key list bkt_1" },
        ],
      },
    });
  });

  it("reports an API failure as BUCKET.API_ERROR with the API code in meta", async () => {
    const result = await makeCli(
      bucketClient({
        routes: {
          "DELETE /v1/buckets/{bucketId}/keys/{keyId}": () =>
            apiFailure(404, { error: { code: "notFound" } }),
        },
      }),
    ).run(
      [
        "bucket",
        "key",
        "delete",
        "bkt_1",
        "bkey_1",
        "--confirm",
        "bkey_1",
        "--json",
      ],
      {},
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "BUCKET.API_ERROR",
        summary: "Failed to delete bucket key",
        meta: { status: 404, apiCode: "notFound" },
      },
    });
  });

  it("refuses to delete a key without consent in a non-interactive run", async () => {
    const calls: Call[] = [];
    const result = await makeCli(bucketClient({ calls })).run(
      ["bucket", "key", "delete", "bkt_1", "bkey_1", "--json"],
      {},
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CONSENT_REQUIRED" },
    });
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("refuses a --confirm that names another key", async () => {
    const calls: Call[] = [];
    const result = await makeCli(bucketClient({ calls })).run(
      [
        "bucket",
        "key",
        "delete",
        "bkt_1",
        "bkey_1",
        "--confirm",
        "bkey_2",
        "--json",
      ],
      {},
    );

    expect(result.exitCode).toBe(2);
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("returns the deleted key id in json mode", async () => {
    const result = await makeCli(bucketClient()).run(
      [
        "bucket",
        "key",
        "delete",
        "bkt_1",
        "bkey_1",
        "--confirm",
        "bkey_1",
        "--json",
      ],
      {},
    );

    expect(result.exitCode).toBe(0);

    printedResult(result.stdout);

    expect(result.envelope).toMatchObject({
      ok: true,
      commandId: "bucket.key.delete",
      result: { key: { id: "bkey_1" }, bucket: { id: "bkt_1" } },
    });
  });

  it("requires credentials", async () => {
    const result = await makeCli(bucketClient(), false).run([
      "bucket",
      "key",
      "delete",
      "bkt_1",
      "bkey_1",
      "--json",
    ]);

    expect(result.exitCode).toBe(2);

    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "CLI.CREDENTIALS_REQUIRED" },
    });
  });
});

describe("bucket commands given an address", () => {
  const ADDRESSES: AddressFixture = {
    projects: [{ ...PROJECTS[0], logicalId: "billing" }],
    branches: {
      proj_1: [
        {
          id: "br_main",
          gitName: "main",
          isDefault: true,
          role: "production",
        },
        { id: "br_pr42", gitName: "pr-42", isDefault: false, role: "preview" },
      ],
    },
    buckets: [
      {
        id: "bkt_files_main",
        name: "files",
        projectId: "proj_1",
        branchId: "br_main",
        logicalId: "billing.files",
      },
      {
        id: "bkt_files_pr42",
        name: "files",
        projectId: "proj_1",
        branchId: "br_pr42",
        logicalId: "billing.files",
      },
    ],
  };

  function addressClient(calls: Call[]) {
    const listing = (call: Call) => ({
      data: addressListing(ADDRESSES, call.path, call.init.params),
    });
    return bucketClient({
      calls,
      routes: {
        "GET /v1/projects": listing,
        "GET /v1/projects/{projectId}/branches": listing,
        "GET /v1/buckets": listing,
        "GET /v1/services": listing,
        "GET /v1/databases": listing,
      },
    });
  }

  it("deletes the bucket the address names, with the address as the consent token", async () => {
    const calls: Call[] = [];
    const result = await makeCli(addressClient(calls)).run(
      [
        "bucket",
        "delete",
        "@pr-42:billing.files",
        "--confirm",
        "@pr-42:billing.files",
        "--json",
      ],
      {},
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls
        .filter((call) => call.method === "DELETE")
        .map((call) => call.init.params?.path?.bucketId),
    ).toEqual(["bkt_files_pr42"]);
  });

  it("refuses the bucket id as consent when the subject was an address", async () => {
    const calls: Call[] = [];
    const result = await makeCli(addressClient(calls)).run(
      [
        "bucket",
        "delete",
        "@billing.files",
        "--confirm",
        "bkt_files_main",
        "--json",
      ],
      {},
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: {
        code: "CLI.CONSENT_REQUIRED",
        why: expect.stringContaining(
          "bucket bkt_files_main in production (branch main)",
        ),
        meta: { consentToken: "@billing.files" },
      },
    });
    expect(calls.some((call) => call.method === "DELETE")).toBe(false);
  });

  it("lists the keys of the default branch's bucket for an address with no environment", async () => {
    const calls: Call[] = [];
    const result = await makeCli(addressClient(calls)).run(
      ["bucket", "key", "list", "@billing.files", "--json"],
      {},
    );

    expect(result.exitCode).toBe(0);
    expect(
      calls
        .filter((call) => call.path === "/v1/buckets/{bucketId}/keys")
        .map((call) => call.init.params?.path?.bucketId),
    ).toEqual(["bkt_files_main"]);
  });

  it("reports an address nothing was deployed at as not found", async () => {
    const result = await makeCli(addressClient([])).run(
      ["bucket", "key", "create", "@billing.uploads", "--json"],
      {},
    );

    expect(result.exitCode).toBe(2);
    expect(result.envelope).toMatchObject({
      ok: false,
      error: { code: "ADDRESS.NOT_FOUND", meta: { expected: "bucket" } },
    });
  });
});

/**
 * The S3_* lines are a dotenv document a user appends to `.env` or
 * sources in a shell. A value either reader would misread is written in
 * single quotes, which both read literally, so it round-trips: a
 * backslash, a tab and a newline included.
 */
describe("bucket key create's dotenv lines", () => {
  const AWKWARD = "s3\\cr\t3t\nend";

  async function lines(secret: string) {
    const result = await makeCli(
      bucketClient({
        routes: {
          "POST /v1/buckets/{bucketId}/keys": () => ({
            data: { data: { ...CREATED_KEY, secretAccessKey: secret } },
          }),
        },
      }),
    ).run(["bucket", "key", "create", "bkt_1"]);
    return result.presented?.presentation.stdout ?? [];
  }

  it("quotes a value a reader would misread, and leaves plain values bare", async () => {
    expect(await lines(AWKWARD)).toEqual([
      "S3_ENDPOINT=https://s3.prisma.io",
      "S3_ACCESS_KEY_ID=AKIAEXAMPLE",
      `S3_SECRET_ACCESS_KEY='${AWKWARD}'`,
      "S3_BUCKET=assets",
    ]);
  });

  it("round-trips through a dotenv parser", async () => {
    const text = `${(await lines(AWKWARD)).join("\n")}\n`;
    expect(parseDotenv(text).S3_SECRET_ACCESS_KEY).toBe(AWKWARD);
  });

  /**
   * No quoting reads back the same in both readers once a value holds a
   * single quote and also a backslash, `$`, `"` or backquote. The line
   * is written for a shell; a dotenv parser keeps the escaping
   * backslashes and reads `\n` as a newline. Pinned here so that any
   * change to it is a decision.
   */
  it.each([
    ["it's", "it's"],
    ["a'b\\c$d", "a'b\\\\c\\$d"],
    ["a'b\\nc", "a'b\\\nc"],
  ])("a dotenv parser reads %j back as %j", async (secret, read) => {
    const text = `${(await lines(secret)).join("\n")}\n`;
    expect(parseDotenv(text).S3_SECRET_ACCESS_KEY).toBe(read);
  });

  it.each([
    AWKWARD,
    "it's",
    "a'b\\c$d",
    "a'b\\nc",
  ])("round-trips %j through a shell's source", async (secret) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "bucket-dotenv-"));
    const file = path.join(dir, ".env");
    await writeFile(file, `${(await lines(secret)).join("\n")}\n`);
    const read = execFileSync(
      "sh",
      ["-c", '. "$0"; printf %s "$S3_SECRET_ACCESS_KEY"', file],
      { encoding: "utf8" },
    );
    expect(read).toBe(secret);
  });
});
