/**
 * `deploy` in a repository with no Composer config: a single-app deploy.
 * The app is one file with a `start` script and no dependencies, so the
 * run needs no package manager and builds nothing.
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";

import { useScratchProject } from "./scratch";
import { describeCommand, session } from "./suite";

const scratch = useScratchProject("deploy");

const SERVER =
  'require("node:http").createServer((_, response) => response.end("single-app e2e")).listen(process.env.PORT);\n';

interface DeployResult {
  readonly app: string;
  readonly project: { readonly id: string };
  readonly branch: { readonly production: boolean };
  readonly service: { readonly id: string; readonly name: string };
  readonly settings: {
    readonly start: { readonly value: string; readonly from: string } | null;
  };
  readonly versionId: string;
  readonly url: string;
  readonly start: { readonly state: string; readonly port?: number };
  readonly promoted: boolean;
}

/** A new deployment's URL can take a moment to route. */
async function fetchText(url: string): Promise<string> {
  let last = "";
  for (let attempt = 0; attempt < 15; attempt += 1) {
    // biome-ignore lint/performance/noAwaitInLoops: each attempt waits for the one before it.
    const response = await fetch(url).catch(() => undefined);
    if (response?.ok) {
      return response.text();
    }
    last = response === undefined ? "no response" : `HTTP ${response.status}`;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  throw new Error(`${url} did not answer: ${last}`);
}

describeCommand("deploy", () => {
  it("deploys an app that has no Composer config, from its own start script", async () => {
    const cli = await session();
    const app = await cli.workdir();
    await writeFile(
      path.join(app, "package.json"),
      JSON.stringify({
        name: "@e2e/web",
        private: true,
        scripts: { start: "node server.js" },
      }),
    );
    await writeFile(path.join(app, "server.js"), SERVER);

    const run = await cli.run(["deploy", "--project", scratch.project().id], {
      cwd: app,
      timeoutMs: 170_000,
    });
    const result = run.envelope.result as DeployResult;

    expect(result.app).toBe("web");
    expect(result.project.id).toBe(scratch.project().id);
    expect(result.branch.production).toBe(true);
    expect(result.settings.start).toEqual({
      value: "node server.js",
      from: "package.json",
    });
    expect(result.start).toEqual({ state: "listening", port: 8080 });
    expect(result.promoted).toBe(true);
    expect(await fetchText(result.url)).toBe("single-app e2e");

    const shown = await scratch.run(["service", "show", result.service.id]);
    const service = shown.envelope.result as {
      readonly service: { readonly name: string };
      readonly liveDeployment?: { readonly id: string } | null;
    };
    expect(service.service.name).toBe("web");
    expect(JSON.stringify(shown.envelope.result)).toContain(result.versionId);
  });
});
