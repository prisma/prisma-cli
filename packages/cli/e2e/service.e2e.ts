/**
 * Creating and enumerating services against the real API, without
 * deploying anything: `service create` is the only way to make a service
 * exist on its own, and `service list` is what proves it did.
 *
 * The blocks run in file order, so the service one creates is the one
 * the next two read and then delete. `service delete` asserts like any
 * other case rather than swallowing failures: the scratch project's
 * teardown removes everything it contains regardless, so nothing here
 * has to double as cleanup.
 */
import { expect, it } from "vitest";

import { scratchName } from "./harness";
import { useScratchProject } from "./scratch";
import { describeCommand } from "./suite";

const scratch = useScratchProject("service");

let serviceName: string | undefined;
let serviceId: string | undefined;

function requireService(): { id: string; name: string } {
  if (serviceId === undefined || serviceName === undefined) {
    throw new Error("service create did not run or did not report a service");
  }
  return { id: serviceId, name: serviceName };
}

interface ServiceRow {
  readonly id: string;
  readonly name: string;
  readonly region?: string;
  readonly liveVersion?: { readonly id: string };
  readonly liveUrl?: string;
}

describeCommand("service create", () => {
  it("creates a service with no region or branch given", async () => {
    const name = scratchName("svc");
    const run = await scratch.run(["service", "create", name]);
    const created = run.envelope.result as {
      readonly project: { readonly id: string };
      readonly branch: { readonly name: string };
      readonly service: ServiceRow;
      readonly changed: boolean;
    };

    expect(created.project.id).toBe(scratch.project().id);
    expect(created.service.id).toBeTruthy();
    expect(created.service.name).toBe(name);
    expect(created.changed).toBe(true);
    // No --region: the API picks the default and reports which one.
    expect(created.service.region).toBeTruthy();
    // No --branch: the fresh project's default branch is main.
    expect(created.branch.name).toBe("main");
    // Nothing has been deployed, so the endpoint domain the service
    // already carries is not presented as a live URL.
    expect(created.service.liveVersion).toBeUndefined();
    expect(created.service.liveUrl).toBeUndefined();

    serviceId = created.service.id;
    serviceName = created.service.name;
  });

  it("answers with the existing service when the name is taken", async () => {
    const existing = requireService();
    const run = await scratch.run(["service", "create", existing.name]);
    const result = run.envelope.result as {
      readonly service: ServiceRow;
      readonly changed: boolean;
    };

    expect(result.service.id).toBe(existing.id);
    expect(result.changed).toBe(false);
  });
});

describeCommand("service list", () => {
  it("lists the service that create made", async () => {
    const existing = requireService();
    const run = await scratch.run(["service", "list"]);
    const listed = run.envelope.result as {
      readonly context: {
        readonly project: { readonly id: string };
        readonly branch: { readonly name: string };
      };
      readonly items: readonly ServiceRow[];
    };

    expect(listed.context.project.id).toBe(scratch.project().id);
    const found = listed.items.find((service) => service.id === existing.id);
    expect(found?.name).toBe(existing.name);
    // Still undeployed, so still no live URL in the listing either.
    expect(found?.liveUrl).toBeUndefined();
  });

  it("with --branch naming a branch the project lacks, says the branch is missing", async () => {
    const missing = scratchName("no-such-branch");
    const run = await scratch.run(["service", "list", "--branch", missing], {
      expectOk: false,
    });

    expect(run.envelope.error?.code).toBe("SERVICE.BRANCH_NOT_FOUND");
    expect(run.envelope.error?.meta).toMatchObject({
      projectId: scratch.project().id,
      branchName: missing,
    });
  });
});

describeCommand("service show", () => {
  it("shows the created service, with nothing deployed to it", async () => {
    const existing = requireService();
    const run = await scratch.run(["service", "show", existing.name]);
    const shown = run.envelope.result as {
      readonly project: { readonly id: string };
      readonly service: { readonly id: string; readonly name: string };
      readonly liveVersion?: unknown;
      readonly liveUrl?: string;
      readonly recentVersions: readonly unknown[];
    };

    expect(shown.project.id).toBe(scratch.project().id);
    expect(shown.service.id).toBe(existing.id);
    expect(shown.service.name).toBe(existing.name);
    // `service create` does not deploy, so these three state the same
    // fact three ways, and each is a separate chance to invent one: no
    // promoted deployment, so no live URL, and no history to show.
    expect(shown.liveVersion).toBeUndefined();
    expect(shown.liveUrl).toBeUndefined();
    expect(shown.recentVersions).toEqual([]);
  });
});

describeCommand("service delete", () => {
  it("without --confirm, refuses and says --branch main is production", async () => {
    const existing = requireService();
    const refused = await scratch.run(
      ["service", "delete", existing.name, "--branch", "main"],
      { expectOk: false },
    );

    expect(refused.envelope.error?.code).toBe("CLI.CONSENT_REQUIRED");
    expect(refused.envelope.error?.why).toContain(
      "in production (branch main)",
    );

    const after = await scratch.run(["service", "list"]);
    const remaining = after.envelope.result as {
      readonly items: readonly ServiceRow[];
    };
    expect(remaining.items.map((service) => service.id)).toContain(existing.id);
  });

  it("deletes the service, and the listing no longer reports it", async () => {
    const existing = requireService();
    const deletion = await scratch.run([
      "service",
      "delete",
      existing.name,
      "--confirm",
      existing.name,
    ]);
    const deleted = deletion.envelope.result as {
      readonly project: { readonly id: string };
      readonly branch: { readonly name: string };
      readonly service: { readonly id: string; readonly name: string };
      readonly versionsDeleted: number;
    };

    expect(deleted.project.id).toBe(scratch.project().id);
    expect(deleted.branch.name).toBe("main");
    expect(deleted.service.id).toBe(existing.id);
    expect(deleted.versionsDeleted).toBe(0);

    const after = await scratch.run(["service", "list"]);
    const remaining = after.envelope.result as {
      readonly items: readonly ServiceRow[];
    };
    expect(remaining.items.map((service) => service.id)).not.toContain(
      existing.id,
    );
  });
});
