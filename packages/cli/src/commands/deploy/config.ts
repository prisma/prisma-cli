import { existsSync } from "node:fs";
import path from "node:path";
import {
  type ConfigSection,
  configSchema,
  defineConfigSection,
  type LoadedConfigFile,
  resolveSectionOverChain,
} from "@prisma/cli-engine";
import { CliStructuredError } from "@prisma/cli-engine/protocol";
import { composerSection } from "@prisma/composer-cli/family";
import type { ServiceConfig } from "@prisma/compute-sdk/service";

/** Composer's configuration, as its own section validator returns it. */
export type ComposerConfig =
  typeof composerSection extends ConfigSection<infer T> ? T : never;

/** The code Composer's validator gives when no loaded prisma.config.ts declares a `composer` section. */
const COMPOSER_SECTION_MISSING = "CONFIG.SECTION_MISSING";

/**
 * The `composer` section as `deploy` reads it. Composer's own validator
 * decides everything: when it reports the section missing, the value is
 * undefined and `deploy` deploys the folder as one Service. Every other
 * answer, valid or not, is Composer's and is passed on unchanged.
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

/** The file names Composer read its configuration from before the `composer` section replaced them. */
const RETIRED_COMPOSER_CONFIG_FILES = ["ts", "mts", "mjs", "js"].map(
  (extension) => `prisma-composer.config.${extension}`,
);

/**
 * True when a repository with no `composer` section is still a Composer
 * app: `--entry` names a file that exists, or a prisma-composer.config.*
 * file is present. An `--entry` that names no file does not count, because
 * prisma/cloud-deploy-action always passes `--entry module.ts`.
 */
export function isComposerApp(input: {
  readonly entry: string | undefined;
  readonly cwd: string;
  readonly configFiles: readonly LoadedConfigFile[];
}): boolean {
  if (
    input.entry !== undefined &&
    existsSync(path.resolve(input.cwd, input.entry))
  ) {
    return true;
  }
  return [
    input.cwd,
    ...input.configFiles.map((file) => path.dirname(file.path)),
  ].some((directory) =>
    RETIRED_COMPOSER_CONFIG_FILES.some((name) =>
      existsSync(path.join(directory, name)),
    ),
  );
}

/**
 * The error for a Composer app that has no `composer` section. It is the
 * engine's error for a missing section with Composer's own finding beside
 * it, which is what `deploy` printed when it needed the section.
 */
export function composerSectionMissingError(
  files: readonly LoadedConfigFile[],
): CliStructuredError {
  const { diagnostics } = composerSection.validate(undefined, {
    files: [],
    keys: {},
  });
  const paths = files.map((file) => file.path);
  return new CliStructuredError(
    "CLI.CONFIG_SECTION_INVALID",
    `The '${composerSection.name}' section is missing: ${
      paths.length === 0
        ? "no config file was found"
        : "no loaded config file declares it"
    }.`,
    {
      ...(paths.length === 0
        ? {}
        : { why: `Config files loaded, nearest first: ${paths.join(", ")}.` }),
      nextActions: [
        {
          kind: "user-choice",
          label: `Declare the '${composerSection.name}' section in ${paths[0] ?? "prisma.config.ts"}, then run the command again.`,
        },
      ],
      diagnostics,
    },
  );
}

/**
 * The `service` section of prisma.config.ts: the Service config. Every
 * field is optional and replaces the Build setting the repository's own
 * files would give.
 */
export const serviceConfigSection = defineConfigSection({
  name: "service",
  schema: configSchema({
    "+": "reject",
    "install?": "string > 0",
    "build?": "string > 0 | null",
    "start?": "string > 0",
    "static?": "string > 0",
    "port?": "1 <= number.integer <= 65535",
  } as const satisfies Record<"+" | `${keyof ServiceConfig}?`, string>),
});

/** The Service config the loaded config files declare. It is empty when none declares a `service` section. */
export function readServiceConfig(
  files: readonly LoadedConfigFile[],
): ServiceConfig {
  const resolved = resolveSectionOverChain(serviceConfigSection, files);
  if (!resolved.ok) {
    const message =
      resolved.cause instanceof Error
        ? resolved.cause.message
        : String(resolved.cause);
    throw new CliStructuredError(
      "CLI.CONFIG_SECTION_INVALID",
      `The 'service' section of ${resolved.file} is invalid: reading it threw '${message.split("\n", 1)[0]?.trim()}'.`,
      { where: { path: resolved.file } },
    );
  }
  const checked = serviceConfigSection.validate(
    resolved.value,
    resolved.provenance,
  );
  if (!checked.ok) {
    const [first] = checked.diagnostics;
    if (first === undefined) {
      throw new Error("the 'service' section is invalid without a diagnostic");
    }
    throw new CliStructuredError(first.code, first.summary, {
      why: first.why,
      nextActions: first.nextActions,
      where: first.where,
      meta: first.meta,
    });
  }
  const { baseDir: _baseDir, ...config } = checked.value;
  return config;
}
