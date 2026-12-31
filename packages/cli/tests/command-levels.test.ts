/**
 * ADR 0008: a command of this repository is Preview when an operation its
 * result comes from is experimental, and GA otherwise. A command that runs
 * another product's command is never above that command's level. The generated SDK
 * keeps the disclaimer pdp-control-plane puts on every operation marked
 * `x-prisma-stability: experimental`. An entry lists every operation its
 * command's result comes from, and leaves out lookups that only find an id,
 * such as resolving an address. The code does not tell the test which
 * operations a command calls, so a change that adds a call updates its entry.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { AnyCommand } from "@prisma/cli-engine";
import { describe, expect, it } from "vitest";
import {
  composerCommandFamily,
  mountedCommands,
  ormCommandFamily,
} from "../src/cli";
import { createDeployCommand } from "../src/commands/deploy/command";

const RESULT_OPERATIONS: Readonly<Record<string, readonly string[]>> = {
  "auth login": ["GET /v1/me", "GET /v1/workspaces/{id}"],
  "auth logout": [],
  "auth whoami": ["GET /v1/me"],
  "auth workspace list": ["GET /v1/me"],
  "auth workspace use": ["GET /v1/me"],
  "auth workspace logout": [],
  "project list": ["GET /v1/projects"],
  "project show": ["GET /v1/projects"],
  "project create": ["POST /v1/projects"],
  "project link": ["GET /v1/projects"],
  "project rename": ["PATCH /v1/projects/{id}"],
  "project delete": ["DELETE /v1/projects/{id}"],
  "project transfer": ["POST /v1/projects/{id}/transfer"],
  "project env add": [
    "POST /v1/projects/{projectId}/branches",
    "POST /v1/environment-variables",
  ],
  "project env update": ["PATCH /v1/environment-variables/{envVarId}"],
  "project env list": ["GET /v1/environment-variables"],
  "project env delete": ["DELETE /v1/environment-variables/{envVarId}"],
  "project variable add": [
    "PUT /v1/projects/{projectId}/variable-groups/{groupName}/variables/{key}",
  ],
  "project variable update": [
    "PUT /v1/projects/{projectId}/variable-groups/{groupName}/variables/{key}",
  ],
  "project variable list": [
    "GET /v1/projects/{projectId}/variable-groups",
    "GET /v1/projects/{projectId}/variable-groups/{groupName}",
    "GET /v1/projects/{projectId}/variable-groups/{groupName}/variables",
    "GET /v1/projects/{projectId}/branches",
    "GET /v1/branches/{branchId}/variables",
    "GET /v1/services/{serviceId}/variables",
  ],
  "project variable delete": [
    "DELETE /v1/projects/{projectId}/variable-groups/{groupName}/variables/{key}",
  ],
  "project variable group create": [
    "POST /v1/projects/{projectId}/variable-groups",
  ],
  "project variable group update": [
    "PATCH /v1/projects/{projectId}/variable-groups/{groupName}",
  ],
  "project variable group list": [
    "GET /v1/projects/{projectId}/variable-groups",
  ],
  "project variable group delete": [
    "DELETE /v1/projects/{projectId}/variable-groups/{groupName}",
  ],
  "postgres list": ["GET /v1/databases"],
  "postgres show": [
    "GET /v1/databases/{databaseId}",
    "GET /v1/databases/{databaseId}/connections",
  ],
  "postgres create": ["POST /v1/databases"],
  "postgres usage": ["GET /v1/databases/{databaseId}/usage"],
  "postgres delete": ["DELETE /v1/databases/{databaseId}"],
  "postgres backup list": [
    "GET /v1/databases/{databaseId}/backups",
    "GET /v1/databases/{databaseId}/backups/pitr",
  ],
  "postgres backup restore": ["POST /v1/databases/{targetDatabaseId}/restore"],
  "postgres pitr show": ["GET /v1/databases/{databaseId}/backups/pitr"],
  "postgres pitr restore": ["POST /v1/databases"],
  "postgres connection list": ["GET /v1/databases/{databaseId}/connections"],
  "postgres connection create": [
    "POST /v1/databases/{databaseId}/connections",
    "GET /v1/connections",
    "POST /v1/connections",
  ],
  "postgres connection rotate": ["POST /v1/connections/{id}/rotate"],
  "postgres connection delete": [
    "GET /v1/connections/{id}",
    "DELETE /v1/connections/{id}",
  ],
  "bucket list": ["GET /v1/buckets"],
  "bucket create": ["POST /v1/buckets"],
  "bucket delete": ["DELETE /v1/buckets/{bucketId}"],
  "bucket key list": ["GET /v1/buckets/{bucketId}/keys"],
  "bucket key create": ["POST /v1/buckets/{bucketId}/keys"],
  "bucket key delete": ["DELETE /v1/buckets/{bucketId}/keys/{keyId}"],
  "branch list": ["GET /v1/projects/{projectId}/branches"],
  "build list": ["GET /v1/builds"],
  "build logs": [
    "GET /v1/builds",
    "GET /v1/builds/{buildId}",
    "GET /v1/builds/{buildId}/logs",
  ],
  "git connect": [
    "GET /v1/source-repositories",
    "POST /v1/source-repositories",
  ],
  "git disconnect": [
    "GET /v1/source-repositories",
    "DELETE /v1/source-repositories/{id}",
  ],
  "service list": ["GET /v1/apps"],
  "service logs": ["GET /v1/deployments/{deploymentId}/logs"],
  "service create": ["POST /v1/apps", "GET /v1/apps"],
  "service show": [
    "GET /v1/apps/{appId}",
    "GET /v1/apps/{appId}/deployments",
    "GET /v1/deployments/{deploymentId}",
  ],
  "service open": ["GET /v1/apps/{appId}"],
  "service version list": [
    "GET /v1/apps/{appId}",
    "GET /v1/apps/{appId}/deployments",
    "GET /v1/deployments/{deploymentId}",
  ],
  "service version show": [
    "GET /v1/deployments/{deploymentId}",
    "GET /v1/apps/{appId}",
  ],
  "service version promote": [
    "POST /v1/apps/{appId}/promote",
    "GET /v1/apps/{appId}",
    "GET /v1/deployments/{deploymentId}",
  ],
  "service version rollback": [
    "POST /v1/apps/{appId}/promote",
    "GET /v1/apps/{appId}",
    "GET /v1/apps/{appId}/deployments",
    "GET /v1/deployments/{deploymentId}",
  ],
  "service version start": [
    "POST /v1/deployments/{deploymentId}/start",
    "GET /v1/deployments/{deploymentId}",
    "GET /v1/apps/{appId}",
  ],
  "service version stop": [
    "POST /v1/deployments/{deploymentId}/stop",
    "GET /v1/deployments/{deploymentId}",
    "GET /v1/apps/{appId}",
  ],
  "service version delete": ["DELETE /v1/deployments/{deploymentId}"],
  "service delete": [
    "DELETE /v1/apps/{appId}",
    "GET /v1/apps/{appId}",
    "GET /v1/apps/{appId}/deployments",
  ],
  "service domain add": [
    "POST /v1/services/{serviceId}/urls",
    "GET /v1/services/{serviceId}/urls",
  ],
  "service domain show": ["GET /v1/urls/{id}"],
  "service domain delete": ["DELETE /v1/urls/{id}"],
  "service domain retry": ["POST /v1/urls/{id}/check"],
  "service domain wait": [
    "GET /v1/urls/{id}",
    "POST /v1/urls/{id}/check",
    "GET /v1/services/{serviceId}/urls",
  ],
  deploy: ["POST /v1/apps/{appId}/deployments"],
  init: [],
  "skills sync": [],
  "skills list": [],
  feedback: [],
  studio: [],
  "telemetry status": [],
  "telemetry enable": [],
  "telemetry disable": [],
};

/** The other product's command that each of these commands runs, and whose
 *  flags, exit codes and result it passes on as its own. */
const RUNS_COMMAND_OF_ANOTHER_PRODUCT: Readonly<Record<string, AnyCommand>> = {
  deploy: composerCommandFamily.commands.deploy as AnyCommand,
};

const LEVELS = ["ea", "preview", "rc", "ga"] as const;

function lowerLevel(
  a: AnyCommand["maturity"],
  b: AnyCommand["maturity"],
): AnyCommand["maturity"] {
  return LEVELS.indexOf(a) < LEVELS.indexOf(b) ? a : b;
}

/** Commands whose level differs from their operations', with the reason. */
const LEVEL_EXCEPTIONS: Readonly<
  Record<
    string,
    { readonly level: AnyCommand["maturity"]; readonly reason: string }
  >
> = {};

const EXPERIMENTAL_DISCLAIMER = "Experimental endpoint:";
const PATH_LINE = /^ {2}"(\/v1\/[^"]+)": \{/;
const OPERATION_LINE = /^ {4}(get|post|put|patch|delete): operations/;

interface Operations {
  readonly all: ReadonlySet<string>;
  readonly experimental: ReadonlySet<string>;
}

function sdkOperations(): Operations {
  const require = createRequire(import.meta.url);
  const sdkDist = path.dirname(require.resolve("@prisma/management-api-sdk"));
  const types = readFileSync(path.join(sdkDist, "index.d.ts"), "utf8");
  const start = types.indexOf("interface paths {");
  const paths = types.slice(start, types.indexOf("\n}\n", start));

  const all = new Set<string>();
  const experimental = new Set<string>();
  let currentPath: string | undefined;
  let doc = "";
  for (const line of paths.split("\n")) {
    const pathLine = PATH_LINE.exec(line);
    if (pathLine) {
      currentPath = pathLine[1];
      doc = "";
      continue;
    }
    if (line.trimStart().startsWith("/**")) doc = "";
    doc += line;
    const operation = OPERATION_LINE.exec(line);
    if (operation && currentPath !== undefined) {
      const key = `${operation[1]?.toUpperCase()} ${currentPath}`;
      all.add(key);
      if (doc.includes(EXPERIMENTAL_DISCLAIMER)) experimental.add(key);
      doc = "";
    }
  }
  return { all, experimental };
}

function operationsReason(experimental: readonly string[]): string {
  if (experimental.length === 0) return "no experimental operation";
  return `experimental: ${experimental.join(", ")}`;
}

const otherProducts = new Set<unknown>([
  ...Object.values(ormCommandFamily.commands),
  ...Object.values(composerCommandFamily.commands),
]);
const ownCommands = Object.entries(mountedCommands).filter(
  ([, command]) => !otherProducts.has(command),
);

describe("command levels follow the platform's stability", () => {
  const operations = sdkOperations();

  it("finds the SDK's operations and its experimental ones", () => {
    expect(operations.all.size).toBeGreaterThan(0);
    expect(operations.experimental.size).toBeGreaterThan(0);
    expect(operations.experimental.size).toBeLessThan(operations.all.size);
  });

  it("lists the result operations of every command of this repository", () => {
    expect(Object.keys(RESULT_OPERATIONS).sort()).toEqual(
      ownCommands.map(([commandPath]) => commandPath).sort(),
    );
  });

  it("keeps only exceptions that are still needed", () => {
    const stale = Object.entries(LEVEL_EXCEPTIONS).flatMap(
      ([commandPath, exception]) => {
        const used = RESULT_OPERATIONS[commandPath];
        if (used === undefined) return [`${commandPath}: not a command`];
        const fromOperations = used.some((operation) =>
          operations.experimental.has(operation),
        )
          ? "preview"
          : "ga";
        return exception.level === fromOperations
          ? [`${commandPath}: its operations already give ${fromOperations}`]
          : [];
      },
    );
    expect(stale).toEqual([]);
  });

  it("names only operations the SDK has", () => {
    const unknown = Object.entries(RESULT_OPERATIONS).flatMap(
      ([commandPath, used]) =>
        used
          .filter((operation) => !operations.all.has(operation))
          .map((operation) => `${commandPath}: ${operation}`),
    );
    expect(unknown).toEqual([]);
  });

  it("gives a command the level of its operations, and never one above the command it runs", () => {
    const wrong = ownCommands.flatMap(([commandPath, command]) => {
      const experimental = (RESULT_OPERATIONS[commandPath] ?? []).filter(
        (operation) => operations.experimental.has(operation),
      );
      const exception = LEVEL_EXCEPTIONS[commandPath];
      const fromOperations =
        exception?.level ?? (experimental.length > 0 ? "preview" : "ga");
      const runs = RUNS_COMMAND_OF_ANOTHER_PRODUCT[commandPath];
      const expected = lowerLevel(fromOperations, runs?.maturity ?? "ga");
      if (command.maturity === expected) return [];
      const because =
        expected === fromOperations
          ? (exception?.reason ?? operationsReason(experimental))
          : `it runs another product's ${expected} command`;
      return [
        `${commandPath}: declares ${command.maturity}, should be ${expected} (${because}). See ADR 0008, "The command list and maturity".`,
      ];
    });
    expect(wrong).toEqual([]);
  });

  it.each(
    LEVELS,
  )("gives deploy the level of Composer's deploy: %s", (maturity) => {
    const composerDeploy = composerCommandFamily.commands.deploy as AnyCommand;
    expect(createDeployCommand({ ...composerDeploy, maturity }).maturity).toBe(
      maturity,
    );
  });
});
