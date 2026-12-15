import type {
  CliStructuredError,
  Diagnostic,
  NextAction,
  Result,
} from "@prisma/cli-engine/protocol";

export const diagnostic: Diagnostic = {
  code: "AUTH.NOT_LOGGED_IN",
  severity: "error",
  summary: "Not logged in",
  nextActions: [
    { kind: "run-command", label: "Sign in", command: "prisma auth login" },
  ],
};

export const nextAction: NextAction = {
  kind: "run-command",
  label: "Sign in",
  command: "prisma auth login",
};

type MutuallyAssignable<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : false
  : false;

export const envelopeIsOkFalseAndDiagnostic: MutuallyAssignable<
  ReturnType<CliStructuredError["toEnvelope"]>,
  { readonly ok: false } & Diagnostic
> = true;

// @ts-expect-error CliErrorEnvelope is no longer exported: nothing writes it
export type { CliErrorEnvelope } from "@prisma/cli-engine/protocol";

export type VoidResult = Result<void, CliStructuredError>;
