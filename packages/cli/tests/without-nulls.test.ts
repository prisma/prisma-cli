import { describe, expect, expectTypeOf, it } from "vitest";
import { type WithoutNulls, withoutNulls } from "../src/output/without-nulls";

describe("withoutNulls", () => {
  it("leaves out every field whose value is null, at any depth", () => {
    expect(
      withoutNulls({
        a: null,
        b: 1,
        c: { d: null, e: "x" },
        f: [{ g: null, h: true }],
      }),
    ).toEqual({ b: 1, c: { e: "x" }, f: [{ h: true }] });
  });

  it("keeps an array's null items, which are values, not absent fields", () => {
    expect(withoutNulls({ list: [null, 1] })).toEqual({ list: [null, 1] });
  });

  it("leaves a Date or class instance as it is, for JSON to write", () => {
    const at = new Date("2026-12-15T00:00:00.000Z");
    const value = withoutNulls({ at, url: new URL("https://prisma.io") });
    expect(value.at).toBe(at);
    expect(JSON.parse(JSON.stringify(value))).toEqual({
      at: "2026-12-15T00:00:00.000Z",
      url: "https://prisma.io/",
    });
  });

  it("types a nullable field as optional", () => {
    const value = withoutNulls({
      a: "x" as string | null,
      b: 1,
    });
    expectTypeOf(value).toEqualTypeOf<
      WithoutNulls<{ a: string | null; b: number }>
    >();
    expectTypeOf(value.a).toEqualTypeOf<string | undefined>();
  });
});
