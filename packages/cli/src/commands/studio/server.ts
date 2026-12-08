/**
 * The local server behind `prisma studio`: it serves Studio's page and
 * browser bundle, and answers the BFF ("backend for frontend") requests
 * the page sends to /bff by running them on the database.
 *
 * It listens on the loopback interface only and answers only requests
 * addressed to it by name (the Host header) from its own page (the
 * Origin header), so neither another machine nor another website open
 * in the browser can run SQL through it.
 *
 * It imports @prisma/studio-core, whose build imports React, so
 * command.ts loads this module only when the command runs.
 */
import { createReadStream } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { pipeline } from "node:stream";
import { text } from "node:stream/consumers";
import type { CliStructuredError } from "@prisma/cli-engine/protocol";
import type { Executor } from "@prisma/studio-core/data";
import {
  type StudioBFFQueryRequest,
  type StudioBFFRequest,
  type StudioBFFSequenceRequest,
  type StudioBFFSqlLintRequest,
  type StudioBFFTransactionRequest,
  serializeError,
} from "@prisma/studio-core/data/bff";
import { Result } from "better-result";
import type { AssetFile } from "./assets";
import type { StudioProvider } from "./connection";
import { portInUseError, serverFailedError } from "./errors";

export const STUDIO_HOST = "127.0.0.1";

export interface StudioServer {
  readonly port: number;
  readonly url: string;
  readonly close: () => Promise<void>;
}

/**
 * Starts the server. With a port, that port or STUDIO.PORT_IN_USE; with
 * none, the preferred port when it is free, else any free port.
 */
export async function startStudioServer(options: {
  readonly executor: Executor;
  readonly provider: StudioProvider;
  readonly assetDir: string;
  readonly port: number | undefined;
  readonly preferredPort: number;
}): Promise<Result<StudioServer, CliStructuredError>> {
  let port = 0;
  const server = createServer((request, response) => {
    handleRequest(request, response, {
      executor: options.executor,
      provider: options.provider,
      assetDir: options.assetDir,
      port,
    }).catch((error: unknown) => {
      if (!response.headersSent) {
        sendText(response, 500, "Internal Server Error");
      } else {
        response.destroy(error instanceof Error ? error : undefined);
      }
    });
  });

  const requested = options.port ?? options.preferredPort;
  let listened = await listen(server, requested);
  if (
    listened.isErr() &&
    options.port === undefined &&
    listened.error === "EADDRINUSE"
  ) {
    listened = await listen(server, 0);
  }
  if (listened.isErr()) {
    return Result.err(
      listened.error === "EADDRINUSE"
        ? portInUseError(requested)
        : serverFailedError(listened.error),
    );
  }
  port = listened.value;

  return Result.ok({
    port,
    url: `http://localhost:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  });
}

function listen(server: Server, port: number): Promise<Result<number, string>> {
  return new Promise((resolve) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      resolve(
        Result.err(error.code === "EADDRINUSE" ? "EADDRINUSE" : error.message),
      );
    };
    const onListening = () => {
      server.off("error", onError);
      resolve(Result.ok((server.address() as AddressInfo).port));
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, STUDIO_HOST);
  });
}

interface RequestContext {
  readonly executor: Executor;
  readonly provider: StudioProvider;
  readonly assetDir: string;
  readonly port: number;
}

type Route = (
  request: IncomingMessage,
  response: ServerResponse,
  context: RequestContext,
) => Promise<void> | void;

const ROUTES: Readonly<Record<string, Route>> = {
  "GET /": (_request, response, context) =>
    send(
      response,
      200,
      "text/html; charset=utf-8",
      studioPage(context.provider),
    ),
  "GET /studio.js": (_request, response, context) =>
    sendAsset(
      response,
      context.assetDir,
      "studio.js",
      "text/javascript; charset=utf-8",
    ),
  "GET /studio.css": (_request, response, context) =>
    sendAsset(
      response,
      context.assetDir,
      "studio.css",
      "text/css; charset=utf-8",
    ),
  "GET /favicon.ico": (_request, response) => {
    response.writeHead(204).end();
  },
  "POST /bff": handleBff,
};

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  context: RequestContext,
): Promise<void> {
  if (!isTrustedRequest(request.headers, context.port)) {
    sendText(response, 403, "Forbidden");
    return;
  }
  const { pathname } = new URL(request.url ?? "/", "http://localhost");
  const method = request.method === "HEAD" ? "GET" : request.method;
  const route = ROUTES[`${method} ${pathname}`];
  if (route === undefined) {
    sendText(response, 404, "Not Found");
    return;
  }
  await route(request, response, context);
}

async function handleBff(
  request: IncomingMessage,
  response: ServerResponse,
  context: RequestContext,
): Promise<void> {
  if (!isJsonRequest(request.headers)) {
    sendText(response, 415, "Unsupported Media Type");
    return;
  }
  const body = await Result.tryPromise(() => text(request));
  if (body.isErr()) {
    sendText(response, 400, "Bad Request");
    return;
  }
  const payload = Result.try(() => JSON.parse(body.value) as unknown);
  if (payload.isErr() || !isBffRequest(payload.value)) {
    sendText(response, 400, "Invalid JSON payload");
    return;
  }
  const abort = new AbortController();
  response.once("close", () => {
    if (!response.writableFinished) {
      abort.abort();
    }
  });
  const answer = await handleBffRequest(
    payload.value,
    context.executor,
    abort.signal,
  );
  if (answer === undefined) {
    sendText(response, 400, "Unknown procedure");
    return;
  }
  send(response, 200, "application/json", JSON.stringify(answer));
}

function isBffRequest(value: unknown): value is StudioBFFRequest {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { procedure?: unknown }).procedure === "string"
  );
}

/**
 * The Host header names this server (a page on another site that
 * rebinds its own name to 127.0.0.1 sends that name, not ours), and an
 * Origin, when the browser sends one, is this server's own.
 */
export function isTrustedRequest(
  headers: IncomingMessage["headers"],
  port: number,
): boolean {
  const allowed = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
  if (port === 80) {
    // A browser leaves the default port out of both headers.
    allowed.add("localhost").add("127.0.0.1");
  }
  const host = headers.host?.toLowerCase();
  if (host === undefined || !allowed.has(host)) {
    return false;
  }
  const origin = headers.origin;
  if (origin === undefined) {
    return true;
  }
  try {
    const { protocol, host: originHost } = new URL(origin);
    return protocol === "http:" && allowed.has(originHost.toLowerCase());
  } catch {
    return false;
  }
}

/** A JSON content type needs a CORS preflight, which this server never
 *  grants, so no other site's form or simple fetch can reach /bff. */
function isJsonRequest(headers: IncomingMessage["headers"]): boolean {
  return (headers["content-type"] ?? "")
    .toLowerCase()
    .startsWith("application/json");
}

type BffAnswer = readonly unknown[];

/**
 * Runs one BFF request on the executor and returns the JSON value the
 * page's BFF client expects: `[error]` or `[null, result]`, and for a
 * sequence one such pair per query that ran. Undefined for a procedure
 * this server does not know.
 */
export function handleBffRequest(
  payload: StudioBFFRequest,
  executor: Executor,
  abortSignal: AbortSignal,
): Promise<BffAnswer | undefined> {
  switch (payload.procedure) {
    case "query":
      return runQuery(payload, executor, abortSignal);
    case "sequence":
      return runSequence(payload, executor, abortSignal);
    case "transaction":
      return runTransaction(payload, executor, abortSignal);
    case "sql-lint":
      return runSqlLint(payload, executor, abortSignal);
    case "query-insights":
      // The page asks for insights only when its BFF client is created
      // with queryInsights, which this CLI's page never does.
      return Promise.resolve(
        failed(new Error("Query insights are not available in the CLI.")),
      );
    default:
      return Promise.resolve(undefined);
  }
}

function failed(error: Error): BffAnswer {
  return [serializeError(error)];
}

async function runQuery(
  payload: StudioBFFQueryRequest,
  executor: Executor,
  abortSignal: AbortSignal,
): Promise<BffAnswer> {
  const [error, result] = await executor.execute(payload.query, {
    abortSignal,
    schema: payload.schema,
  });
  return error ? failed(error) : [null, result];
}

async function runSequence(
  payload: StudioBFFSequenceRequest,
  executor: Executor,
  abortSignal: AbortSignal,
): Promise<BffAnswer> {
  const [first, second] = payload.sequence ?? [];
  if (first === undefined || second === undefined) {
    return [failed(new Error("A sequence needs two queries."))];
  }
  const [firstError, firstResult] = await executor.execute(first, {
    abortSignal,
  });
  if (firstError) {
    return [failed(firstError)];
  }
  const [secondError, secondResult] = await executor.execute(second, {
    abortSignal,
  });
  return [
    [null, firstResult],
    secondError ? failed(secondError) : [null, secondResult],
  ];
}

async function runTransaction(
  payload: StudioBFFTransactionRequest,
  executor: Executor,
  abortSignal: AbortSignal,
): Promise<BffAnswer> {
  if (executor.executeTransaction === undefined) {
    return failed(
      new Error("This database does not support transactions in Studio."),
    );
  }
  const [error, results] = await executor.executeTransaction(
    payload.queries ?? [],
    {
      abortSignal,
    },
  );
  return error ? failed(error) : [null, results];
}

async function runSqlLint(
  payload: StudioBFFSqlLintRequest,
  executor: Executor,
  abortSignal: AbortSignal,
): Promise<BffAnswer> {
  if (executor.lintSql === undefined) {
    return failed(
      new Error("This database does not support SQL lint in Studio."),
    );
  }
  const [error, result] = await executor.lintSql(
    {
      schema: payload.schema,
      schemaVersion: payload.schemaVersion,
      sql: payload.sql,
    },
    { abortSignal },
  );
  return error ? failed(error) : [null, result];
}

function sendAsset(
  response: ServerResponse,
  assetDir: string,
  file: AssetFile,
  contentType: string,
): void {
  const stream = createReadStream(join(assetDir, file));
  stream.once("error", () => {
    if (response.headersSent) {
      response.destroy();
    } else {
      sendText(response, 404, "Not Found");
    }
  });
  stream.once("open", () => {
    // The browser can leave before the file opens; this callback runs
    // outside handleRequest's catch, so it must not throw.
    if (response.destroyed) {
      stream.destroy();
      return;
    }
    response.writeHead(200, { ...HEADERS, "Content-Type": contentType });
    // pipeline, not pipe: a response the browser abandons also closes
    // the file.
    pipeline(stream, response, () => {});
  });
}

const HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

function send(
  response: ServerResponse,
  status: number,
  contentType: string,
  body: string,
): void {
  response.writeHead(status, { ...HEADERS, "Content-Type": contentType });
  response.end(body);
}

function sendText(
  response: ServerResponse,
  status: number,
  body: string,
): void {
  send(response, status, "text/plain; charset=utf-8", body);
}

function studioPage(provider: StudioProvider): string {
  return `<!doctype html>
<html lang="en" style="height: 100%">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Prisma Studio</title>
    <link rel="stylesheet" href="/studio.css" />
    <style>
      html, body, #root { height: 100%; }
      body { margin: 0; padding: 0; }
    </style>
  </head>
  <body>
    <div id="root" data-provider="${provider}"></div>
    <script type="module" src="/studio.js"></script>
  </body>
</html>`;
}
