import { describe, expect, it } from "vitest";
import { nullPaths, printedResult } from "./helpers/printed-result";

const envelope = (result: unknown) =>
  `${JSON.stringify({ formatVersion: 1, ok: true, result })}\n`;

describe("printedResult", () => {
  it("returns the result a command printed", () => {
    expect(printedResult(envelope({ a: 1 }))).toEqual({ a: 1 });
  });

  it("reads the result event that ends a stream", () => {
    const stream = [
      JSON.stringify({ kind: "start", formatVersion: 1 }),
      JSON.stringify({
        kind: "result",
        envelope: { ok: true, result: { a: 1 } },
      }),
    ].join("\n");
    expect(printedResult(stream)).toEqual({ a: 1 });
  });

  it("fails on a null anywhere", () => {
    expect(() =>
      printedResult(envelope({ items: [{ region: null }] })),
    ).toThrow();
  });

  it("accepts a null its test names", () => {
    expect(
      printedResult(envelope({ project: null }), {
        allowNull: ["result.project"],
      }),
    ).toEqual({ project: null });
  });

  it("finds every null path", () => {
    expect(nullPaths({ a: null, b: [{ c: null }], d: 1 }, "result")).toEqual([
      "result.a",
      "result.b[0].c",
    ]);
  });
});
