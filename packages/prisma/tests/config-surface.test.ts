import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  describeTypes,
  packageCompilerOptions,
} from "../scripts/config-surface";

const options = packageCompilerOptions(path.join(import.meta.dirname, ".."));

function fixture(name: string): string {
  return path.join(import.meta.dirname, "fixtures/config-surface", name);
}

describe("describeTypes", { timeout: 30_000 }, () => {
  it("writes out every declaration the exports reach, and nothing else", () => {
    expect(describeTypes(fixture("entry.d.ts"), options)).toBe(
      `export Options = Settings
export define

// from prisma
interface Settings {
    port?: number;
    source: Source;
}

// from prisma
type Source = "file" | "flag";

declare const define: <T extends Record<string, Settings>>(config: T) => T;`,
    );
  });

  it("keeps overloads in the order they are declared", () => {
    expect(describeTypes(fixture("overloads.d.ts"), options)).toBe(
      `export choose

declare function choose(value: string): "text";

declare function choose(value: number): "number";`,
    );
  });

  it("says which type a renamed import stands for", () => {
    expect(describeTypes(fixture("renamed-import.d.ts"), options)).toContain(
      `// Chosen is Source from prisma

interface Config {
    source: Chosen;
}`,
    );
  });

  it("refuses a type it cannot find", () => {
    expect(() => describeTypes(fixture("unresolved.d.ts"), options)).toThrow(
      "Cannot find the declaration of Missing",
    );
  });

  it("refuses to export a whole module", () => {
    expect(() =>
      describeTypes(fixture("namespace-export.d.ts"), options),
    ).toThrow("Cannot record the export settings: it is a whole module");
  });

  it("refuses an import type", () => {
    expect(() => describeTypes(fixture("import-type.d.ts"), options)).toThrow(
      'Cannot record the type import("./settings").Settings',
    );
  });
});
