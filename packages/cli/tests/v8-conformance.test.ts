/**
 * The two conformance checks that have real subjects in this package:
 * import purity on the shell's published output, and validator no-throw
 * on every config section the shell mounts.
 *
 * They live here rather than in @repo/cli-conformance so the checker
 * stays upstream of everything it checks. That direction matters: the
 * checker importing this package would make its own typecheck traverse
 * the whole command tree and depend on the engine's built declarations.
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  checkImportPurity,
  type PackageManifest,
} from "@repo/cli-conformance/import-purity";
import { sweepBuiltOutput } from "@repo/cli-conformance/module-graph";
import { sectionsFrom } from "@repo/cli-conformance/subjects";
import { checkValidatorNoThrow } from "@repo/cli-conformance/validator-no-throw";
import { describe, expect, test } from "vitest";
import { SHELL_ALLOWED_UNIMPORTED } from "../scripts/shell-conformance-inputs";
import {
  composerCommandFamily,
  deployCommandFamily,
  mountedCommands,
  ormCommandFamily,
  platformCommandFamily,
  skillsCommandFamily,
} from "../src/cli";

const HERE = fileURLToPath(new URL(".", import.meta.url));

describe("conformance: validator no-throw", () => {
  const sections = sectionsFrom({
    // The deploy family comes before Composer's: both declare the `composer`
    // section, and the deploy family's validator runs Composer's, so checking
    // it checks both.
    families: [
      platformCommandFamily,
      deployCommandFamily,
      composerCommandFamily,
      ormCommandFamily,
      skillsCommandFamily,
    ],
    commands: mountedCommands,
  });

  /**
   * Pins the subject set. When the ORM slice adds a second section this
   * fails, which is the point: a new validator gets checked rather than
   * silently skipped.
   */
  test("the shell mounts the service, composer, orm and skills sections", () => {
    expect(sections.map((section) => section.name)).toEqual([
      "service",
      "composer",
      "orm",
      "skills",
    ]);
  });

  test("every config-section validator the shell mounts survives hostile input", () => {
    expect(checkValidatorNoThrow({ sections })).toEqual([]);
  });
});

describe("conformance: import purity", () => {
  test("the built shell imports only what its manifest declares", async () => {
    const output = await sweepBuiltOutput(`${HERE}../dist`);
    const manifest = JSON.parse(
      await readFile(`${HERE}../package.json`, "utf8"),
    ) as PackageManifest;
    expect(
      checkImportPurity({
        label: "@prisma/cli",
        output,
        manifest,
        allowedUnimported: SHELL_ALLOWED_UNIMPORTED,
        // Anti-vacuity, and more: these two are the engine boundary this
        // package exists to compose, so a build that stopped importing
        // either one is a broken shell rather than a tidy one.
        requiredSpecifiers: [
          "@prisma/cli-engine",
          "@prisma/composer-cli/family",
        ],
      }),
    ).toEqual([]);
  });
});
