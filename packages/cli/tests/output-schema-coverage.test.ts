/**
 * ADR 0008: each command's result has a JSON Schema file, named by its
 * `outputSchema`, that the compatibility check compares with the last
 * release. A command that names none has a result scripts read and
 * nothing checks, so it could change shape unnoticed. This covers every
 * mounted command, the ORM's and Composer's included. A server command,
 * such as `lsp`, prints no envelope, so it has no result to describe.
 * That each named file can be read is tests/compat-check.test.ts's: it
 * reads them all.
 */
import { describe, expect, it } from "vitest";
import { mountedCommands } from "../src/cli";

/** Result and session commands that name no schema, with the reason. */
const WITHOUT_SCHEMA: Readonly<Record<string, string>> = {};

const commands = Object.entries(mountedCommands);

describe("result schemas of mounted commands", () => {
  it("every result or session command names one, unless it is excepted with a reason", () => {
    const unnamed = commands
      .filter(
        ([commandPath, command]) =>
          command.kind !== "server-command" &&
          command.outputSchema === undefined &&
          !Object.hasOwn(WITHOUT_SCHEMA, commandPath),
      )
      .map(([commandPath]) => commandPath);
    expect(unnamed).toEqual([]);
  });

  it("exempts the server commands, which cannot declare one", () => {
    const servers = commands
      .filter(([, command]) => command.kind === "server-command")
      .map(([commandPath]) => commandPath);
    expect(servers).toContain("lsp");
  });

  it("excepts only mounted result or session commands that name none", () => {
    for (const commandPath of Object.keys(WITHOUT_SCHEMA)) {
      const command = mountedCommands[commandPath];
      if (command === undefined || command.kind === "server-command") {
        throw new Error(
          `${commandPath} is not a mounted result or session command`,
        );
      }
      expect(command.outputSchema, commandPath).toBeUndefined();
    }
  });
});
