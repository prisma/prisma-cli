// biome-ignore-all lint/performance/noAwaitInLoops: The upward walk stops at the first hit, so checks must run sequentially.
import { stat } from "node:fs/promises";
import path from "node:path";

/** The nearest ancestor of cwd with a `.prisma/` directory, or null.
 *  Pure filesystem checks: no config file is read. */
export function findNearestPrismaDir(cwd: string): Promise<string | null> {
  return findNearestAncestor(
    cwd,
    async (dir) =>
      (await statOrNull(path.join(dir, ".prisma")))?.isDirectory() === true,
  );
}

/** The nearest ancestor of cwd holding `.prisma/<file>`. A `.prisma/`
 *  directory without that file does not stop the walk: it may hold only
 *  state, a skills opt-out or a deploy copy. */
export function findNearestPrismaFile(
  cwd: string,
  file: string,
): Promise<string | null> {
  return findNearestAncestor(
    cwd,
    async (dir) =>
      (await statOrNull(path.join(dir, ".prisma", file)))?.isFile() === true,
  );
}

async function findNearestAncestor(
  cwd: string,
  matches: (dir: string) => Promise<boolean>,
): Promise<string | null> {
  let dir = path.resolve(cwd);
  for (;;) {
    if (await matches(dir)) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return null;
    }
    dir = parent;
  }
}

async function statOrNull(
  candidate: string,
): Promise<Awaited<ReturnType<typeof stat>> | null> {
  try {
    return await stat(candidate);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return null;
    }
    throw error;
  }
}
