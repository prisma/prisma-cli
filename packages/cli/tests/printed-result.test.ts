import { describe, expect, it } from "vitest";
import { nullPaths, printedResult } from "./helpers/printed-result";

const envelope = (result: unknown) =>
  `${JSON.stringify({ formatVersion: 1, ok: true, result })}\n`;

const BUCKET_DELETE_SCHEMA = /bucket-delete-output\.schema\.json/;

describe("printedResult", () => {
  it("returns the result a command printed", () => {
    expect(printedResult(envelope({ a: 1 }))).toEqual({ a: 1 });
  });

  it("checks a command's result against its published schema", () => {
    const printed = (result: unknown) =>
      `${JSON.stringify({
        formatVersion: 1,
        ok: true,
        commandId: "bucket.delete",
        result,
      })}\n`;
    expect(printedResult(printed({ bucket: { id: "bkt_1" } }))).toEqual({
      bucket: { id: "bkt_1" },
    });
    expect(() => printedResult(printed({ bucket: { id: 1 } }))).toThrow(
      BUCKET_DELETE_SCHEMA,
    );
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
