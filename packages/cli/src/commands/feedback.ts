import type { Presentations } from "@prisma/cli-engine";
import {
  defineCommand,
  flag,
  noDataLines,
  positional,
} from "@prisma/cli-engine";
import { CliStructuredError, ok } from "@prisma/cli-engine/protocol";
import { CLI_NAME } from "../cli-name";
import {
  FEEDBACK_TIMEOUT_MS,
  unreachableDetail,
  unreadableBodyDetail,
} from "../lib/feedback";
import { getCliVersion } from "../lib/version";
import { withoutNulls } from "../output/without-nulls";
import { outputSchemaFor } from "../result-schemas";

const DEFAULT_FEEDBACK_ENDPOINT =
  "https://hiieirp2pwqnjvq9axzyg6d0.fra.prisma.build/feedback";
// Mirrors the feedback service's own limits so refusals happen before the
// network round trip.
const MAX_MESSAGE_LENGTH = 4_000;
const MAX_EMAIL_LENGTH = 320;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface FeedbackContext {
  cliVersion: string;
  runtime: { name: string; version: string };
  platform: string;
  arch: string;
}

/** What `feedback` prints under `--json`. */
export interface FeedbackJson {
  /** The feedback's id, when the service returned one. */
  id?: string;
  /** The email given with the feedback. */
  email?: string;
  /** The client the feedback was sent from. */
  client: {
    cliVersion: string;
    runtime: { name: string; version: string };
    platform: string;
    arch: string;
  };
}

interface FeedbackResult {
  id: string | null;
  email: string | null;
  /** The client the feedback was sent from, as the feedback carried it. */
  client: FeedbackContext;
}

function sendFailedError(detail: string): CliStructuredError {
  return new CliStructuredError(
    "FEEDBACK.SEND_FAILED",
    "Feedback could not be delivered",
    {
      why: detail,
      nextActions: [
        { kind: "user-choice", label: "Check your network and rerun." },
      ],
    },
  );
}

function messageRequiredError(): CliStructuredError {
  return new CliStructuredError(
    "FEEDBACK.MESSAGE_REQUIRED",
    "Feedback message required",
    {
      why: "The message argument is empty.",
      nextActions: [
        { kind: "user-choice", label: "Pass a non-empty message." },
        {
          kind: "run-command",
          label: "Send feedback",
          command: `${CLI_NAME} feedback "the deploy flow is great"`,
        },
      ],
    },
  );
}

function messageTooLongError(length: number): CliStructuredError {
  return new CliStructuredError(
    "FEEDBACK.MESSAGE_TOO_LONG",
    "Feedback message too long",
    {
      why: `The message is ${length} characters; the limit is ${MAX_MESSAGE_LENGTH}.`,
      nextActions: [{ kind: "user-choice", label: "Shorten the message." }],
    },
  );
}

function emailInvalidError(value: string): CliStructuredError {
  return new CliStructuredError("FEEDBACK.EMAIL_INVALID", "Invalid email", {
    why: `"${value}" is not a valid email address of at most ${MAX_EMAIL_LENGTH} characters.`,
    nextActions: [
      {
        kind: "user-choice",
        label:
          "Pass a valid address with --email, or drop the flag to stay anonymous.",
      },
      {
        kind: "run-command",
        label: "Send feedback with a contact address",
        command: `${CLI_NAME} feedback "please add X" --email you@example.com`,
      },
    ],
  });
}

function feedbackPresentations(result: FeedbackResult): Presentations {
  return {
    stdout: noDataLines(
      "Sending feedback has no data; its exit code says whether it was sent.",
    ),
    json: (): FeedbackJson => withoutNulls(result),
    next: () => [],
    human: () => [
      { kind: "summary", status: "ok", text: "Feedback sent. Thank you!" },
      {
        kind: "fields",
        rows: [
          ...(result.id ? [{ label: "id", value: result.id }] : []),
          { label: "sent as", value: result.email ?? "anonymous" },
          {
            label: "included",
            value: `CLI ${result.client.cliVersion}, ${result.client.runtime.name} ${result.client.runtime.version}, ${result.client.platform} ${result.client.arch}`,
          },
        ],
      },
    ],
  };
}

async function readServiceError(
  response: Response,
  signal: AbortSignal,
): Promise<string> {
  let payload: { error?: { message?: unknown } } | null;
  try {
    payload = (await response.json()) as {
      error?: { message?: unknown };
    } | null;
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }
    return "";
  }
  return typeof payload?.error?.message === "string"
    ? ` (${payload.error.message})`
    : "";
}

async function sendFeedback(
  endpoint: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Response> {
  try {
    return await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent": `${CLI_NAME}/${getCliVersion()}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(FEEDBACK_TIMEOUT_MS),
      ]),
    });
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }
    throw sendFailedError(unreachableDetail(error));
  }
}

async function readSubmissionId(
  response: Response,
  signal: AbortSignal,
): Promise<string | null> {
  // The body read runs under the same abort signal as the request, so a
  // stalled response or a user cancellation here must not be mistaken for a
  // fully received non-JSON body.
  let payload: { id?: unknown } | null;
  try {
    payload = (await response.json()) as { id?: unknown } | null;
  } catch (error) {
    if (signal.aborted) {
      throw error;
    }
    if (!(error instanceof SyntaxError)) {
      throw sendFailedError(unreadableBodyDetail(error));
    }
    // The body arrived but was not JSON; the submission itself succeeded.
    payload = null;
  }
  return typeof payload?.id === "string" ? payload.id : null;
}

async function postFeedback(
  endpoint: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
): Promise<string | null> {
  const response = await sendFeedback(endpoint, body, signal);

  if (!response.ok) {
    throw sendFailedError(
      `The feedback service responded with HTTP ${response.status}${await readServiceError(response, signal)}.`,
    );
  }

  return readSubmissionId(response, signal);
}

export const feedbackCommand = defineCommand({
  outputSchema: outputSchemaFor("feedback"),
  help: {
    summary: "Send feedback to the Prisma CLI team",
    description:
      "Anonymous unless --email is passed. Every submission includes the CLI version, node version, and OS platform/arch, and nothing else.",
    examples: [
      'feedback "the deploy flow is great"',
      'feedback "please add X" --email you@example.com',
    ],
  },
  args: {
    flags: {
      email: flag.string({
        brief:
          "Contact email if you want a reply; feedback is anonymous without it",
        placeholder: "address",
      }),
    },
    positionals: {
      message: positional.string({
        brief: "Feedback text (up to 4000 characters)",
        placeholder: "message",
      }),
    },
  },
  handler: async (args, ctx) => {
    const message = args.positionals.message.trim();
    if (!message) {
      throw messageRequiredError();
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      throw messageTooLongError(message.length);
    }

    const email = args.flags.email?.trim();
    if (
      email !== undefined &&
      (email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email))
    ) {
      throw emailInvalidError(args.flags.email ?? "");
    }

    const context: FeedbackContext = {
      cliVersion: getCliVersion(),
      runtime: { ...ctx.host.runtime },
      platform: ctx.host.platform,
      arch: ctx.host.arch,
    };
    const id = await postFeedback(
      ctx.env.PRISMA_CLI_FEEDBACK_URL || DEFAULT_FEEDBACK_ENDPOINT,
      {
        message,
        ...(email ? { email } : {}),
        meta: {
          cliVersion: context.cliVersion,
          nodeVersion: context.runtime.version,
          platform: context.platform,
          arch: context.arch,
        },
      },
      ctx.signal,
    );

    const result: FeedbackResult = {
      id,
      email: email ?? null,
      client: context,
    };
    return ok(ctx.present({ data: result }, feedbackPresentations(result)));
  },
});
