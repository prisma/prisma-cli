import { isAbsolute, resolve } from "node:path";
import type { CliStructuredError } from "@prisma/cli-engine/protocol";
import { Result } from "better-result";
import { connectionRequiredError, unsupportedDatabaseError } from "./errors";

/** The databases Studio opens, by the driver the CLI ships for each. */
export type StudioProvider = "postgres" | "mysql" | "sqlite";

const PROVIDERS: Readonly<Record<string, StudioProvider>> = {
  "postgres:": "postgres",
  "postgresql:": "postgres",
  "mysql:": "mysql",
  "file:": "sqlite",
};

/** Any query parameter naming a password, as `password` and
 *  `sslpassword` do for the PostgreSQL and MySQL drivers. */
const PASSWORD_PARAM = /pass/i;
/** A file: URL's query and fragment, which are not part of the path. */
const QUERY_OR_FRAGMENT = /[?#].*$/s;

export interface StudioConnection {
  readonly provider: StudioProvider;
  /** What the driver opens: the connection URL, or for SQLite the
   *  database file's absolute path. */
  readonly target: string;
  /** The connection with every credential replaced, safe to print. */
  readonly redacted: string;
  /** The credentials in the connection, for redacting driver errors. */
  readonly secrets: readonly string[];
}

/**
 * The database Studio opens: `--db` first, then the orm section's
 * `db.connection`, the order every db command reads them in. A SQLite
 * `file:` path is relative to `baseDir`: the working directory for
 * `--db`, the declaring config file's directory for the config value.
 */
export function resolveConnection(
  value: unknown,
  baseDir: string,
): Result<StudioConnection, CliStructuredError> {
  if (typeof value !== "string" || value.trim() === "") {
    return Result.err(connectionRequiredError());
  }
  const connection = value.trim();
  const url = URL.parse(connection);
  const provider = url === null ? undefined : PROVIDERS[url.protocol];
  if (url === null || provider === undefined) {
    // The scheme alone: the rest of the string can hold a password.
    return Result.err(unsupportedDatabaseError(url?.protocol));
  }
  if (provider === "sqlite") {
    // file: URLs drop relative paths, so read the path as written.
    const path = connection
      .slice("file:".length)
      .replace(QUERY_OR_FRAGMENT, "");
    const target = isAbsolute(path) ? path : resolve(baseDir, path);
    return Result.ok({ provider, target, redacted: target, secrets: [] });
  }
  return Result.ok({
    provider,
    target: connection,
    ...redact(url),
  });
}

function redact(url: URL): { redacted: string; secrets: string[] } {
  const copy = new URL(url);
  const secrets: string[] = [];
  if (copy.password !== "") {
    // Drivers see the decoded password; a malformed escape cannot be
    // decoded, and is then redacted as written.
    const decoded = Result.try(() => decodeURIComponent(copy.password));
    secrets.push(decoded.isOk() ? decoded.value : copy.password);
    copy.password = "****";
  }
  for (const [name, value] of url.searchParams) {
    if (PASSWORD_PARAM.test(name) && value !== "") {
      secrets.push(value);
      copy.searchParams.set(name, "****");
    }
  }
  return { redacted: copy.toString(), secrets };
}

/** Removes the connection's credentials from text a driver wrote. */
export function redactIn(text: string, connection: StudioConnection): string {
  return connection.secrets.reduce(
    (redacted, secret) => redacted.split(secret).join("****"),
    text,
  );
}
