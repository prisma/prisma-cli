#!/usr/bin/env node

// Confirms the registry actually serves versions the workflow just
// published: `pnpm publish` reporting success is not the same as the
// version being resolvable. The registry is eventually consistent, so a
// miss is not a failure — never appearing is.
//
// Usage: node scripts/verify-published.mjs <spec>...

import { execFile } from "node:child_process";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// npm has taken up to nine minutes to show a version it accepted, and a run
// that gives up first leaves the release without its GitHub Release.
const TIMEOUT_MS = 15 * 60_000;
const DELAY_MS = 15_000;
const NPM_VIEW_TIMEOUT_MS = 60_000;
const NPM_NOT_FOUND_PATTERN = /\bE404\b/;

/**
 * Polls until every spec resolves, or reports the first that never does.
 * All specs share one deadline. A registry error is retried until then,
 * and reported if it was the last answer.
 *
 * @param {readonly string[]} specs
 * @param {{
 *   check: (spec: string) => Promise<boolean>,
 *   sleep: (ms: number) => Promise<void>,
 *   now: () => number,
 *   timeoutMs: number,
 *   delayMs: number,
 * }} io
 * @returns {Promise<{ ok: true } | { ok: false, spec: string, error: unknown }>}
 */
export async function waitForAll(specs, io) {
  const deadline = io.now() + io.timeoutMs;
  for (const spec of specs) {
    // biome-ignore lint/performance/noAwaitInLoops: the specs share one deadline, and the first one missing ends the run
    const missing = await waitFor(spec, deadline, io);
    if (missing !== undefined) return { ok: false, spec, error: missing.error };
  }
  return { ok: true };
}

/** Undefined once the spec resolves; at the deadline, its last error. */
async function waitFor(spec, deadline, io) {
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: each attempt exists only because the previous one failed
    const answer = await ask(spec, io.check);
    if (answer.resolved) return undefined;
    if (io.now() + io.delayMs > deadline) return { error: answer.error };
    await io.sleep(io.delayMs);
  }
}

async function ask(spec, check) {
  try {
    return { resolved: await check(spec), error: undefined };
  } catch (error) {
    if (isSpawnFailure(error)) throw error;
    return { resolved: false, error };
  }
}

/** Node gives a string code when npm could not start, a number when it ran. */
function isSpawnFailure(error) {
  return typeof error?.code === "string";
}

/**
 * Whether a failed `npm view` means the version is absent (E404), as
 * opposed to npm itself failing — no binary, no network, no auth.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
export function isNotFoundError(error) {
  if (typeof error !== "object" || error === null) return false;
  const { stderr, stdout } =
    /** @type {{ stderr?: string, stdout?: string }} */ (error);
  return NPM_NOT_FOUND_PATTERN.test(`${stderr ?? ""}\n${stdout ?? ""}`);
}

async function resolvesOnRegistry(spec) {
  try {
    await execFileAsync("npm", ["view", spec, "version", "--prefer-online"], {
      timeout: NPM_VIEW_TIMEOUT_MS,
    });
    return true;
  } catch (error) {
    if (isNotFoundError(error)) return false;
    throw error;
  }
}

function describe(error) {
  return error.stderr?.trim() || error.message;
}

async function main() {
  const specs = process.argv.slice(2);
  if (specs.length === 0) {
    console.error("Usage: node scripts/verify-published.mjs <spec>...");
    process.exit(1);
  }
  const result = await waitForAll(specs, {
    check: async (spec) => {
      try {
        const ok = await resolvesOnRegistry(spec);
        console.log(ok ? `${spec} resolves.` : `${spec} not resolvable yet...`);
        return ok;
      } catch (error) {
        console.log(`${spec} could not be looked up: ${describe(error)}`);
        throw error;
      }
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: Date.now,
    timeoutMs: TIMEOUT_MS,
    delayMs: DELAY_MS,
  });
  if (!result.ok) {
    console.error(
      `::error::${result.spec} never became resolvable in ${TIMEOUT_MS / 60_000} minutes. It may still be propagating, but this run cannot say it shipped. When it appears, re-run this run's failed jobs.`,
    );
    if (result.error !== undefined) {
      console.error(`The last lookup failed: ${describe(result.error)}`);
    }
    process.exit(1);
  }
  console.log(`All ${specs.length} published version(s) resolve.`);
}

const isDirectRun =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) await main();
