import { describe, expect, test } from "vitest";
import { validateJson } from "../src/checks/schema-validate";

const schema = {
  type: "object",
  properties: {
    name: { type: "string", pattern: "^--" },
    maturity: { enum: ["ga", "rc"] },
    count: { type: "number" },
    tags: { type: "array", items: { type: "string" } },
    value: { anyOf: [{ type: "string" }, { type: "boolean" }] },
    version: { const: 1 },
  },
  required: ["name", "maturity"],
};

describe("validateJson", () => {
  test("a value that matches has no problems", () => {
    expect(
      validateJson(
        {
          name: "--force",
          maturity: "ga",
          count: 2,
          tags: ["a"],
          value: true,
          version: 1,
          extra: "ignored",
        },
        schema,
      ),
    ).toEqual([]);
  });

  test.each([
    ["a missing required property", { maturity: "ga" }, "$.name: required"],
    ["a wrong type", { name: 1, maturity: "ga" }, "$.name: expected string"],
    [
      "a value outside an enum",
      { name: "--a", maturity: "beta" },
      "$.maturity",
    ],
    ["a bad item", { name: "--a", maturity: "ga", tags: [1] }, "$.tags[0]"],
    [
      "no matching variant",
      { name: "--a", maturity: "ga", value: 3 },
      "$.value",
    ],
    ["a pattern miss", { name: "force", maturity: "ga" }, "$.name"],
    ["a wrong const", { name: "--a", maturity: "ga", version: 2 }, "$.version"],
    ["not an object", [], "$: expected object"],
  ])("reports %s", (_name, value, problem) => {
    const problems = validateJson(value, schema);
    expect(problems.some((p) => p.startsWith(problem))).toBe(true);
  });

  test("follows $ref into $defs", () => {
    const withRef = {
      $defs: { s: { type: "string" } },
      type: "object",
      properties: { a: { $ref: "#/$defs/s" } },
    };
    expect(validateJson({ a: 1 }, withRef)).toEqual(["$.a: expected string"]);
  });
});
