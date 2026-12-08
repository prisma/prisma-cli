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

/**
 * The URL with its passwords replaced, and every form of each password
 * a driver's error text could carry: as written in the URL (percent
 * escapes and all) and decoded.
 */
function redact(url: URL): { redacted: string; secrets: string[] } {
  const copy = new URL(url);
  const secrets = new Set<string>();
  if (copy.password !== "") {
    addForms(secrets, copy.password);
    copy.password = "****";
  }
  for (const pair of url.search.slice(1).split("&")) {
    const at = pair.indexOf("=");
    const name = decodedForm(at === -1 ? pair : pair.slice(0, at));
    const written = at === -1 ? "" : pair.slice(at + 1);
    if (PASSWORD_PARAM.test(name) && written !== "") {
      addForms(secrets, written.replaceAll("+", " "));
      addForms(secrets, written);
    }
  }
  for (const name of new Set(url.searchParams.keys())) {
    // Every value of a repeated parameter: a driver may read any one.
    const values = url.searchParams.getAll(name);
    if (PASSWORD_PARAM.test(name) && values.some((value) => value !== "")) {
      copy.searchParams.set(name, "****");
    }
  }
  // Longest first, so redactIn never leaves the rest of a secret that
  // contains a shorter one.
  return {
    redacted: copy.toString(),
    secrets: [...secrets].sort((a, b) => b.length - a.length),
  };
}

/** A malformed escape does not decode; the written form still counts. */
function addForms(secrets: Set<string>, written: string): void {
  secrets.add(written);
  secrets.add(decodedForm(written));
}

/** A query component as URLSearchParams reads it, or as written when
 *  an escape is malformed. */
function decodedForm(written: string): string {
  const decoded = Result.try(() =>
    decodeURIComponent(written.replaceAll("+", " ")),
  );
  return decoded.isOk() ? decoded.value : written;
}

/** Removes the connection's credentials from text a driver wrote. */
export function redactIn(text: string, connection: StudioConnection): string {
  return connection.secrets.reduce(
    (redacted, secret) => redacted.split(secret).join("****"),
    text,
  );
}
