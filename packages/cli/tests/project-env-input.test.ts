import os from "node:os";
import type { CliStructuredError } from "@prisma/cli-engine/protocol";
import { describe, expect, it } from "vitest";
import { requireEnvScope } from "../src/commands/project/env-shared";
import { resolveEnvWriteSource } from "../src/controllers/app-env";
import {
  parseKeyValuePositional,
  resolveEnvScope,
  validateKey,
} from "../src/lib/app/env-config";
import {
  parseEnvFileContents,
  readEnvFileAssignments,
} from "../src/lib/app/env-file";

function codeOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return (error as CliStructuredError).code;
  }
  return undefined;
}

describe("the error code for each kind of bad project env input", () => {
  it.each([
    [
      "both --role and --branch",
      { roleName: "preview", branchName: "main" },
      "PROJECT.ENV_CONFLICTING_FLAGS",
    ],
    ["an unknown --role", { roleName: "staging" }, "PROJECT.ENV_ROLE_INVALID"],
    ["no scope on a write", {}, "PROJECT.ENV_SCOPE_REQUIRED"],
  ])("reports %s with its own code", (_name, flags, code) => {
    expect(
      codeOf(() =>
        resolveEnvScope(flags, { requireExplicit: true, command: "add" }),
      ),
    ).toBe(code);
  });

  it("reports a write with no scope as PROJECT.ENV_SCOPE_REQUIRED from requireEnvScope", () => {
    expect(codeOf(() => requireEnvScope({}, "delete"))).toBe(
      "PROJECT.ENV_SCOPE_REQUIRED",
    );
  });

  it.each([
    [
      "both KEY=VALUE and --file",
      "A=1",
      ".env",
      "PROJECT.ENV_CONFLICTING_FLAGS",
    ],
    ["--file without a path", undefined, "", "PROJECT.ENV_FILE_PATH_REQUIRED"],
    [
      "neither KEY=VALUE nor --file",
      undefined,
      undefined,
      "PROJECT.ENV_ASSIGNMENT_REQUIRED",
    ],
  ])("reports %s with its own code", (_name, assignment, file, code) => {
    expect(codeOf(() => resolveEnvWriteSource(assignment, file, "add"))).toBe(
      code,
    );
  });

  it.each([
    ["no assignment", undefined, {}, "PROJECT.ENV_ASSIGNMENT_REQUIRED"],
    ["no = separator", "not-a-key", {}, "PROJECT.ENV_ASSIGNMENT_INVALID"],
    ["a key not set in the shell", "MY_KEY", {}, "PROJECT.ENV_VALUE_MISSING"],
    ["an empty value", "MY_KEY=", {}, "PROJECT.ENV_VALUE_EMPTY"],
    ["an empty key", "=value", {}, "PROJECT.ENV_KEY_INVALID"],
    ["a lowercase key", "my_key=value", {}, "PROJECT.ENV_KEY_INVALID"],
  ])("reports %s on the command line with its own code", (_name, raw, env, code) => {
    expect(codeOf(() => parseKeyValuePositional(raw, "add", env))).toBe(code);
  });

  it("reports a key over 256 characters as PROJECT.ENV_KEY_INVALID", () => {
    expect(codeOf(() => validateKey("A".repeat(257), "add"))).toBe(
      "PROJECT.ENV_KEY_INVALID",
    );
  });

  it.each([
    ["no assignments", "# nothing\n", "PROJECT.ENV_FILE_EMPTY"],
    ["an invalid key", "my_key=1\n", "PROJECT.ENV_KEY_INVALID"],
    ["a key set twice", "A=1\nA=2\n", "PROJECT.ENV_FILE_DUPLICATE_KEY"],
    ["an empty value", "A=\n", "PROJECT.ENV_VALUE_EMPTY"],
  ])("reports a file with %s with its own code", (_name, contents, code) => {
    expect(codeOf(() => parseEnvFileContents(contents, ".env", "add"))).toBe(
      code,
    );
  });

  it("reports a file that cannot be read as PROJECT.ENV_FILE_UNREADABLE", async () => {
    await expect(
      readEnvFileAssignments(os.tmpdir(), "no-such-file.env", "add"),
    ).rejects.toMatchObject({ code: "PROJECT.ENV_FILE_UNREADABLE" });
  });
});
