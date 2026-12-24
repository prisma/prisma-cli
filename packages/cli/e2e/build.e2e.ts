/** Real-API runs of the build commands, on builds this file reports. */
import { beforeAll, expect, it } from "vitest";

import { apiBaseUrl, serviceToken } from "./deployed-service";
import { useScratchProject } from "./scratch";
import { describeCommand, session } from "./suite";

const scratch = useScratchProject("build");

const FAILING_STEP = "DEPLOY.PREFLIGHT_FAILED";
const ERROR_MESSAGE = [
  "Deploy failed. 1 platform variable a service needs has no value:",
  '  - OWNER_PASSWORD  (read by service "app", field "ownerPassword")',
  "",
  "Set it on the platform, then deploy again:",
  "  - prisma project variable add 'OWNER_PASSWORD=<value>' --group 'preview'",
].join("\n");

let buildId: string;
let failedBuildId: string;

async function callBuildsApi(
  method: "POST" | "PATCH",
  path: string,
  body: Readonly<Record<string, string>>,
): Promise<string> {
  const response = await fetch(`${apiBaseUrl()}/v1/builds${path}`, {
    method,
    headers: {
      authorization: `Bearer ${serviceToken()}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(
      `could not ${method} a build: HTTP ${response.status} ${await response.text()}`,
    );
  }
  return ((await response.json()) as { data: { id: string } }).data.id;
}

/** Reports a build the way `prisma deploy` does from a laptop. Only a
 *  GitHub Actions run can report a build that has a log, and this suite
 *  has none, so `build logs` is checked on the answers for such builds. */
function reportBuild(branchName: string): Promise<string> {
  return callBuildsApi("POST", "", {
    source: "cli",
    commitSha: "0123456789abcdef0123456789abcdef01234567",
    branchName,
    projectId: scratch.project().id,
  });
}

/** The pending build comes last, so that it is the newest. */
beforeAll(async () => {
  failedBuildId = await reportBuild("broken");
  await callBuildsApi("PATCH", `/${failedBuildId}`, {
    state: "failed",
    failingStep: FAILING_STEP,
    errorMessage: ERROR_MESSAGE,
  });
  buildId = await reportBuild("main");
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

  it("prints why the newest failed build failed", async () => {
    const cli = await session();
    const run = await cli.runText(["build", "list"], {
      cwd: scratch.project().cwd,
    });

    expect(run.exitCode).toBe(0);
    expect(run.stderr).toContain(
      `Build ${failedBuildId} of branch broken failed at step ${FAILING_STEP}:`,
    );
    expect(run.stderr).toContain(ERROR_MESSAGE);
  });
});

describeCommand("build logs", () => {
  it("says why a failed build with no log failed", async () => {
    const run = await scratch.run(["build", "logs", failedBuildId], {
      expectOk: false,
    });

    expect(run.envelope.error?.code).toBe("BUILD.API_ERROR");
    expect(run.envelope.error?.why).toContain(
      "was not reported by a GitHub Actions run",
    );
    expect(run.envelope.error?.why).toContain(FAILING_STEP);
    expect(run.envelope.error?.why).toContain(ERROR_MESSAGE);
  });

  it("reads the newest build, and says one that did not run in GitHub Actions has no log", async () => {
    const run = await scratch.run(["build", "logs"], { expectOk: false });

    expect(run.envelope.ok).toBe(false);
    expect(run.envelope.error?.code).toBe("BUILD.API_ERROR");
    expect(run.envelope.error?.why).toContain(
      "was not reported by a GitHub Actions run",
    );
  });
});
