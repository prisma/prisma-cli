import type { Envelope, JsonOutput } from "@prisma/cli-engine";

/** The envelope a real bin wrote under `--json`: the one line a result
 *  command prints, or the `result` event that ends a stream. */
export function envelopeFromStdout(stdout: string): Envelope | undefined {
  const last = stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as JsonOutput)
    .at(-1);
  if (last === undefined || !("kind" in last)) {
    return last;
  }
  return last.kind === "result" ? last.envelope : undefined;
}
