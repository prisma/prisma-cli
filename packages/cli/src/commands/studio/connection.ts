import type { CliStructuredError } from "@prisma/cli-engine/protocol";
import { Result } from "better-result";
import { connectionRequiredError, unsupportedDatabaseError } from "./errors";

const POSTGRES_SCHEMES = new Set(["postgres", "postgresql"]);
const URL_SCHEME = /^([a-z][a-z0-9+.-]*):/i;
/** `//user:password@`, for a string the URL parser rejects. */
const USERINFO_PASSWORD = /\/\/([^:/@]+):[^@/]*@/;

/**
 * The connection string Studio opens: `--db` first, then the orm
 * section's `db.connection`, the order every db command reads them in.
 * Only a PostgreSQL URL is accepted; the CLI ships no other driver.
 */
export function resolveConnection(
  flagValue: string | undefined,
  configValue: unknown,
): Result<string, CliStructuredError> {
  const connection =
    flagValue ?? (typeof configValue === "string" ? configValue : undefined);
  if (connection === undefined || connection.trim() === "") {
    return Result.err(connectionRequiredError());
  }
  const scheme = connectionScheme(connection);
  if (scheme === undefined || !POSTGRES_SCHEMES.has(scheme)) {
    return Result.err(unsupportedDatabaseError(scheme ?? connection));
  }
  return Result.ok(connection);
}

function connectionScheme(connection: string): string | undefined {
  const match = URL_SCHEME.exec(connection.trim());
  return match?.[1]?.toLowerCase();
}

/** The connection string with its password replaced, safe to print. */
export function redactConnection(connection: string): string {
  try {
    const url = new URL(connection);
    if (url.password !== "") {
      url.password = "****";
    }
    return url.toString();
  } catch {
    return connection.replace(USERINFO_PASSWORD, "//$1:****@");
  }
}

/** Removes the connection string's password from text a driver wrote. */
export function redactIn(text: string, connection: string): string {
  try {
    const { password } = new URL(connection);
    return password === ""
      ? text
      : text.split(decodeURIComponent(password)).join("****");
  } catch {
    return text;
  }
}
