import type { ManagementApiClient } from "@prisma/management-api-sdk";
import { describe, expect, it, vi } from "vitest";
import { resolveDatabase } from "../src/controllers/database";
import {
  createManagementDatabaseProvider,
  type DatabaseProvider,
} from "../src/lib/database/provider";

const signal = new AbortController().signal;

describe("database errors raised before or after the API answers", () => {
  it("refuses a blank database id or name as POSTGRES.DATABASE_REQUIRED, without listing databases", async () => {
    const listDatabases = vi.fn();
    const provider = { listDatabases } as unknown as DatabaseProvider;
    const target = { project: { id: "proj_1" } } as never;

    await expect(
      resolveDatabase(provider, target, "   ", undefined, signal),
    ).rejects.toMatchObject({
      code: "POSTGRES.DATABASE_REQUIRED",
      message: "Database id or name required",
    });
    expect(listDatabases).not.toHaveBeenCalled();
  });

  it("reports a database response with no project id as POSTGRES.RESPONSE_INVALID, with no API status in meta", async () => {
    const client = {
      GET: vi.fn().mockResolvedValue({
        data: { data: { id: "db_1", name: "main" } },
        response: new Response(null, { status: 200 }),
      }),
    };
    const provider = createManagementDatabaseProvider(
      client as unknown as ManagementApiClient,
      { workspaceId: "ws_1" },
    );

    const error = await provider
      .showDatabase("db_1")
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: "POSTGRES.RESPONSE_INVALID",
      message: "Database response did not include a project id",
    });
    expect((error as { meta?: unknown }).meta).toBeUndefined();
  });
});
