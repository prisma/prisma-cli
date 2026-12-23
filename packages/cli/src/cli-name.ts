/**
 * The CLI's user-facing identity, in one place: the binary on PATH is
 * `prisma`, published by the `prisma` package, and every user-facing
 * command string and notice consumes this constant rather than
 * restating the name. The `@prisma/cli` package installs the same shell
 * under the name `prisma-cli`; what a user is told to type is the
 * unified binary's name.
 */
export const CLI_NAME = "prisma";

/** The unified CLI's docs section. */
export const CLI_DOCS_URL = "https://www.prisma.io/docs/cli";

/**
 * Base URL for structured-error documentation links. The engine composes
 * each diagnostic's docsUrl as base + code; every code is documented at
 * this page (registry: docs/reference/error-reference.md).
 */
export const DOCS_ERRORS_BASE_URL =
  "https://www.prisma.io/docs/cli/error-reference/";

/** With the flags, because without a terminal `orm init` cannot ask for
 *  them and refuses to run. */
export const ORM_INIT_COMMAND = `${CLI_NAME} orm init --target postgres --authoring psl`;
