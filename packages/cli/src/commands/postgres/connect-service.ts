/** `postgres connection create --service`: saves a database URL as a
 *  variable on a Service that exists, and redeploys the Service. */
import type { Block } from "@prisma/cli-engine";
import { ok } from "@prisma/cli-engine/protocol";
import { isAddress } from "../../lib/address/address";
import { serializeServiceConnect } from "../../presenters/database";
import type {
  DatabaseConnectionSummary,
  ServiceConnectResult,
} from "../../types/database";
import { runCommandAction } from "../service/errors";
import { resolveServiceReadState } from "../service/target";
import {
  branchMismatchError,
  type ConnectRequest,
  connectRedeployFailedError,
  noAccessError,
  openServiceCommand,
  variableTakenError,
} from "./connect-service-errors";
import {
  type PostgresCommandContext,
  resolvePostgresDatabase,
} from "./context";
import { postgresTargetLabel } from "./presentation";

const COMMAND_NAME = "postgres connection create";

function resultFields(
  { variable, service, pooled, connection }: ServiceConnectResult,
  url: string | null,
): Block {
  return {
    kind: "fields",
    rows: [
      {
        label: "variable",
        value: `${variable} on ${service.name} (${pooled ? "pooled" : "direct"} URL)`,
      },
      { label: "connection", value: connection.id },
      ...(url === null ? [] : [{ label: "url", value: url }]),
    ],
  };
}

export async function connectService(
  request: ConnectRequest,
  ctx: PostgresCommandContext,
) {
  const { variable, pooled } = request;
  const { provider, projectId, projectName, database, branchName, address } =
    await resolvePostgresDatabase(
      ctx,
      request.scope,
      request.database,
      COMMAND_NAME,
    );
  const { service, target } = await resolveServiceReadState(ctx, {
    serviceName: request.service,
    ...(isAddress(request.service)
      ? {}
      : { projectRef: projectId, branchName }),
    commandName: COMMAND_NAME,
  });

  const resultWith = (
    changed: boolean,
    connection: DatabaseConnectionSummary,
  ): ServiceConnectResult => ({
    changed,
    projectId,
    projectName,
    database,
    connection,
    service: { id: service.id, name: service.name },
    variable,
    pooled,
  });

  const connections = await provider.listServiceConnections(service.id, {
    signal: ctx.signal,
  });
  const existing = connections.find(({ variables }) =>
    variables.some(({ key }) => key === variable),
  );
  if (existing) {
    const sameUrl =
      existing.databaseId === database.id &&
      existing.variables.some(
        (entry) => entry.key === variable && entry.pooled === pooled,
      );
    if (!sameUrl) {
      throw variableTakenError(request, database, service, { existing });
    }
    const result = resultWith(false, existing);
    return ok(
      ctx.present(
        { data: result },
        {
          human: (): Block[] => [
            {
              kind: "summary",
              status: "info",
              text: `Service "${service.name}" is already connected to database "${database.name}". Nothing was changed.`,
            },
            resultFields(result, null),
          ],
          stdout: () => [[existing.id, variable]],
          json: () => serializeServiceConnect(result),
          next: () => [],
        },
      ),
    );
  }

  // The API redeploys only a Service that has a version.
  const redeploys = service.liveDeploymentId !== null;
  const step = `connect and redeploy ${service.name}`;
  if (redeploys) {
    ctx.report({ kind: "step-started", step });
  }
  const outcome = await provider
    .connectService({
      databaseId: database.id,
      serviceId: service.id,
      name: request.name,
      variable,
      pooled,
      signal: ctx.signal,
    })
    .catch((error) => {
      if (redeploys) {
        ctx.report({ kind: "step-finished", step, outcome: "failed" });
      }
      throw error;
    });
  if (redeploys) {
    ctx.report({
      kind: "step-finished",
      step,
      outcome: outcome.status === "connected" ? "ok" : "failed",
    });
  }

  switch (outcome.status) {
    case "variable-taken":
      throw variableTakenError(request, database, service, {
        meta: outcome.meta,
      });
    case "other-branch":
      throw branchMismatchError(
        request,
        database,
        service,
        target.branch.name,
        outcome.meta,
      );
    case "no-access":
      throw noAccessError(database, service, outcome.meta);
    case "redeploy-failed":
      throw connectRedeployFailedError(
        variable,
        database,
        service,
        outcome.connectionId,
        outcome.redeploy,
      );
    case "connected":
      break;
  }

  const result = resultWith(true, outcome.connection);
  return ok(
    ctx.present(
      { data: result },
      {
        human: (): Block[] => [
          {
            kind: "summary",
            status: "ok",
            text: `Connected Service "${service.name}" to database "${database.name}" in ${postgresTargetLabel(projectName, target.branch.name)}.`,
          },
          ...(redeploys
            ? []
            : [
                {
                  kind: "summary" as const,
                  status: "info" as const,
                  text: `${service.name} has no version yet. Its first deploy uses the variable.`,
                },
              ]),
          resultFields(result, redeploys ? service.liveUrl : null),
        ],
        stdout: () => [[outcome.connection.id, variable]],
        json: () => serializeServiceConnect(result),
        next: () => [
          redeploys
            ? runCommandAction(
                `Open ${service.name}`,
                openServiceCommand(
                  request.service,
                  address
                    ? {
                        project: address.project.id,
                        branch: address.branch.gitName,
                      }
                    : request.scope,
                ),
              )
            : runCommandAction(`Deploy ${service.name}`, "deploy"),
        ],
      },
    ),
  );
}
