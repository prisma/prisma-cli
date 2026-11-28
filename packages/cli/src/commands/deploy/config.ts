import { existsSync } from "node:fs";
import path from "node:path";
import {
  type ConfigSection,
  configSchema,
  defineConfigSection,
  type LoadedConfigFile,
  resolveSectionOverChain,
} from "@prisma/cli-engine";
import {
  CliStructuredError,
  type Diagnostic,
} from "@prisma/cli-engine/protocol";
import { composerSection } from "@prisma/composer-cli/family";
import type { AppConfig } from "@prisma/compute-sdk/app";

/** Composer's configuration, as its own section validator returns it. */
export type ComposerConfig =
  typeof composerSection extends ConfigSection<infer T> ? T : never;

/** The code Composer's validator gives when no loaded prisma.config.ts declares a `composer` section. */
const COMPOSER_SECTION_MISSING = "CONFIG.SECTION_MISSING";

/**
 * The `composer` section as `deploy` reads it. Composer's own validator
 * decides everything: when it reports the section missing, the value is
 * undefined and the deploy is a single-app deploy. Every other answer,
 * valid or not, is Composer's and is passed on unchanged.
 */
export const deployConfigSection = defineConfigSection<
  ComposerConfig | undefined
>({
  name: composerSection.name,
  ...(composerSection.merge === undefined
    ? {}
    : { merge: composerSection.merge }),
  validate: (raw, provenance) => {
    const checked = composerSection.validate(raw, provenance);
    const missing =
      !checked.ok &&
      checked.diagnostics.length === 1 &&
      checked.diagnostics[0]?.code === COMPOSER_SECTION_MISSING;
    return missing ? { ok: true, value: undefined, diagnostics: [] } : checked;
  },
});

function errorFromDiagnostic(
  diagnostic: Diagnostic,
  why = diagnostic.why,
): CliStructuredError {
  return new CliStructuredError(diagnostic.code, diagnostic.summary, {
    why,
    nextActions: diagnostic.nextActions,
    where: diagnostic.where,
    meta: diagnostic.meta,
  });
}

/** The file names Composer read its configuration from before the `composer` section replaced them. */
const RETIRED_COMPOSER_CONFIG_FILES = ["ts", "mts", "mjs", "js"].map(
  (extension) => `prisma-composer.config.${extension}`,
);

/**
 * Why a repository with no `composer` section is still a Composer app:
 * `--entry` names a file that exists, or a prisma-composer.config.* file
 * is present. Undefined when neither holds.
 */
export function composerAppSign(input: {
  readonly entry: string | undefined;
  readonly cwd: string;
  readonly configFiles: readonly LoadedConfigFile[];
}): string | undefined {
  if (
    input.entry !== undefined &&
    existsSync(path.resolve(input.cwd, input.entry))
  ) {
    return `--entry names ${input.entry}, which exists, so this is a Prisma Composer app.`;
  }
  const directories = [
    input.cwd,
    ...input.configFiles.map((file) => path.dirname(file.path)),
  ];
  const retired = directories
    .flatMap((directory) =>
      RETIRED_COMPOSER_CONFIG_FILES.map((name) => path.join(directory, name)),
    )
    .find((file) => existsSync(file));
  return retired === undefined
    ? undefined
    : `${retired} exists, so this is a Prisma Composer app.`;
}

/** Composer's own "section missing" error, for a Composer app that has no `composer` section. */
export function composerSectionMissingError(sign: string): CliStructuredError {
  const checked = composerSection.validate(undefined, { files: [], keys: {} });
  const diagnostic = checked.diagnostics[0];
  if (checked.ok || diagnostic === undefined) {
    throw new Error(
      "Composer's section validator accepted a missing `composer` section",
    );
  }
  return errorFromDiagnostic(
    diagnostic,
    diagnostic.why === undefined ? sign : `${sign} ${diagnostic.why}`,
  );
}

/**
 * The `app` section of prisma.config.ts: the App config of a single-app
 * deploy. Every field is optional and replaces the Build setting the
 * repository's own files would give.
 */
export const appConfigSection = defineConfigSection({
  name: "app",
  schema: configSchema({
    "+": "reject",
    "install?": "string > 0",
    "build?": "string > 0 | null",
    "start?": "string > 0",
    "static?": "string > 0",
    "port?": "1 <= number.integer <= 65535",
  }),
});

/** The App config the loaded config files declare; empty when none declares an `app` section. */
export function readAppConfig(files: readonly LoadedConfigFile[]): AppConfig {
  const resolved = resolveSectionOverChain(appConfigSection, files);
  if (!resolved.ok) {
    const message =
      resolved.cause instanceof Error
        ? resolved.cause.message
        : String(resolved.cause);
    throw new CliStructuredError(
      "CLI.CONFIG_SECTION_INVALID",
      `The 'app' section of ${resolved.file} is invalid: reading it threw '${message.split("\n", 1)[0]?.trim()}'.`,
      { where: { path: resolved.file } },
    );
  }
  const checked = appConfigSection.validate(
    resolved.value,
    resolved.provenance,
  );
  if (!checked.ok) {
    const [first] = checked.diagnostics;
    if (first === undefined) {
      throw new Error("the 'app' section is invalid without a diagnostic");
    }
    throw errorFromDiagnostic(first);
  }
  const { baseDir: _baseDir, ...config } = checked.value;
  return config;
}
