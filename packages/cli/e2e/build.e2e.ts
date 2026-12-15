/** Real-API runs of the build commands, on a build this file reports. */
import { beforeAll, expect, it } from "vitest";

import { apiBaseUrl, serviceToken } from "./deployed-service";
import { useScratchProject } from "./scratch";
import { describeCommand } from "./suite";

const scratch = useScratchProject("build");

let buildId: string;

/** Reports a build the way `prisma deploy` does from a laptop. Only a
 *  GitHub Actions run can report a build that has a log, and this suite
 *  has none, so `build logs` is checked on the answer for this build. */
beforeAll(async () => {
  const response = await fetch(`${apiBaseUrl()}/v1/builds`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${serviceToken()}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      source: "cli",
      commitSha: "0123456789abcdef0123456789abcdef01234567",
      branchName: "main",
      projectId: scratch.project().id,
    }),
  });
  if (!response.ok) {
    throw new Error(
      `could not report a build: HTTP ${response.status} ${await response.text()}`,
    );
  }
  buildId = ((await response.json()) as { data: { id: string } }).data.id;
});

describeCommand("build list", () => {
  it("lists the project's builds, including one just reported", async () => {
    const run = await scratch.run(["build", "list"]);
    const result = run.envelope.result as {
      readonly context: { readonly project: { readonly id: string } };
      readonly items: ReadonlyArray<{
        readonly id: string;
        readonly state: string;
        readonly branch: { readonly name: string };
      }>;
    };

    expect(run.exitCode).toBe(0);
    expect(result.context.project.id).toBe(scratch.project().id);
    expect(result.items).toContainEqual(
      expect.objectContaining({
        id: buildId,
        state: "pending",
        branch: { name: "main" },
      }),
    );
  });
});

describeCommand("build logs", () => {
  it("reads the newest build, and says one that did not run in GitHub Actions has no log", async () => {
    const run = await scratch.run(["build", "logs"], { expectOk: false });

    expect(run.envelope.ok).toBe(false);
    expect(run.envelope.error?.code).toBe("BUILD.API_ERROR");
    expect(run.envelope.error?.why).toContain(
      "was not reported by a GitHub Actions run",
    );
  });
});
