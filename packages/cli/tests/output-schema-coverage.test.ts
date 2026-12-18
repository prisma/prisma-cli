/**
 * ADR 0008: each command's result has a JSON Schema file, named by its
 * `outputSchema`, that the compatibility check compares with the last
 * release. A command that names none has a result scripts read and
 * nothing checks, so it could change shape unnoticed. This covers every
 * mounted command, the ORM's and Composer's included. That each named
 * file can be read is tests/compat-check.test.ts's: it reads them all.
 */
import { describe, expect, it } from "vitest";
import { mountedCommands } from "../src/cli";

const WITHOUT_SCHEMA: Readonly<Record<string, string>> = {
  lsp: "A server command: it speaks the language-server protocol on stdout and prints no envelope.",
};

function outputSchemaOf(command: unknown): string | undefined {
  return (command as { outputSchema?: string }).outputSchema;
}

describe("result schemas of mounted commands", () => {
  it("every mounted command names one, unless it is excepted with a reason", () => {
    const unnamed = Object.entries(mountedCommands)
      .filter(
        ([commandPath, command]) =>
          outputSchemaOf(command) === undefined &&
          !Object.hasOwn(WITHOUT_SCHEMA, commandPath),
      )
      .map(([commandPath]) => commandPath);
    expect(unnamed).toEqual([]);
  });

  it("excepts only mounted commands that name none", () => {
    for (const commandPath of Object.keys(WITHOUT_SCHEMA)) {
      const command = mountedCommands[commandPath];
      expect(command, commandPath).toBeDefined();
      expect(outputSchemaOf(command), commandPath).toBeUndefined();
    }
  });
});
