/** `postgres connection delete` for a connection that a Service uses. */
import { type Block, noDataLines } from "@prisma/cli-engine";
import { type Diagnostic, ok } from "@prisma/cli-engine/protocol";
import type {
  DatabaseConnectionShowRecord,
  DatabaseProvider,
  FailedRedeploy,
} from "../../lib/database/provider";
import {
  type ConnectionDeleteJson,
  connectionServiceOutput,
} from "../../presenters/database";
import { runCommandAction } from "../service/errors";
import type { ServiceSummary } from "../service/results";
import type { PostgresCommandContext } from "./context";

/** The connection is deleted; only the Service's new version failed. */
function redeployFailedDiagnostic(
  connectionId: string,
  service: ServiceSummary,
  { versionId, meta }: FailedRedeploy,
): Diagnostic {
  return {
    code: "SERVICE.DEPLOY_FAILED",
    severity: "warn",
    summary: `The new version of ${service.name} did not go live.`,
    why: `${service.name} is disconnected. A version of it that still runs has a database URL that no longer works.`,
    meta: {
      connectionId,
      serviceId: service.id,
      ...(versionId === undefined ? {} : { versionId }),
      ...meta,
    },
    nextActions: [
      ...(versionId === undefined
        ? []
        : [
            runCommandAction(
              "Read the logs",
              `service logs --version-id ${versionId}`,
            ),
          ]),
      runCommandAction(`Deploy ${service.name}`, "deploy"),
    ],
  };
}

export async function disconnectService(
  ctx: PostgresCommandContext,
  provider: DatabaseProvider,
  connection: DatabaseConnectionShowRecord,
  service: ServiceSummary,
) {
  const { id, database } = connection;
  const keys = connection.variables.map(({ key }) => key).join(", ");
  await ctx.prompt.consent(
    `This disconnects Service "${service.name}" from database "${database.name}": it ${keys ? `removes ${keys} from ${service.name}, ` : ""}redeploys ${service.name}, and deletes the credentials.`,
    { token: id },
  );

  const step = `disconnect and redeploy ${service.name}`;
  ctx.report({ kind: "step-started", step });
  const failed = await provider
    .removeConnection(id, { signal: ctx.signal })
    .catch((error) => {
      ctx.report({ kind: "step-finished", step, outcome: "failed" });
      throw error;
    });
  ctx.report({
    kind: "step-finished",
    step,
    outcome: failed === null ? "ok" : "failed",
  });

  const result: ConnectionDeleteJson = {
    connection: { id, ...connectionServiceOutput(connection) },
  };
  return ok(
    ctx.present(
      {
        data: result,
        diagnostics:
          failed === null
            ? []
            : [redeployFailedDiagnostic(id, service, failed)],
      },
      {
        human: (): Block[] => [
          {
            kind: "summary",
            status: "ok",
            text: `Disconnected Service "${service.name}" from database "${database.name}".`,
          },
          {
            kind: "fields",
            rows: [
              { label: "connection", value: `${id} (deleted)` },
              ...(keys
                ? [
                    {
                      label: "variable",
                      value: `${keys} (removed from ${service.name})`,
                    },
                  ]
                : []),
            ],
          },
        ],
        stdout: noDataLines(
          "A delete has no data; its exit code is the result.",
        ),
        json: () => result,
        next: () => [],
      },
    ),
  );
}
