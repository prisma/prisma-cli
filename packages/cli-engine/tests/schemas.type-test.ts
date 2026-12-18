/**
 * Each arktype type behind a published JSON Schema equals the
 * TypeScript interface it describes, so the two cannot drift.
 *
 * The schemas are deliberately wider in two places, and the comparison
 * says so: an open set is any string (a diagnostic's code, a next
 * action's kind, the command list's command kind, flag type and
 * positional type), and a result is any object. An event of an unknown
 * kind is a separate branch, compared on its own.
 */
import type {
  CommandList,
  CommandListEntry,
  CommandListFlag,
  CommandListPositional,
  CompletedEnvelope,
  ErroredEnvelope,
  StreamEvent,
  TelemetryPreference,
  TelemetryStatus,
} from "@prisma/cli-engine";
import type { Diagnostic, NextAction } from "@prisma/cli-engine/protocol";
import type {
  commandListType,
  diagnosticType,
  envelopeType,
  knownStreamEventType,
  nextActionType,
  streamEventType,
  unknownStreamEventType,
} from "../src/schemas";
import type {
  telemetryPreferenceResultType,
  telemetryStatusResultType,
} from "../src/telemetry/result-types";

type Plain<T> = T extends readonly (infer U)[]
  ? Plain<U>[]
  : T extends object
    ? { -readonly [K in keyof T]: Plain<T[K]> }
    : T;

type Equal<A, B> = [Plain<A>] extends [Plain<B>]
  ? [Plain<B>] extends [Plain<A>]
    ? true
    : false
  : false;

type WireNextAction = Omit<NextAction, "kind"> & { readonly kind: string };

type WireDiagnostic = Omit<Diagnostic, "code" | "nextActions"> & {
  readonly code: string;
  readonly nextActions: readonly WireNextAction[];
};

type Wire<T> = Omit<T, "diagnostics" | "nextActions"> & {
  readonly diagnostics: readonly WireDiagnostic[];
  readonly nextActions: readonly WireNextAction[];
};

type WireCompleted = Wire<CompletedEnvelope<Record<string, unknown>>>;
type WireErrored = Wire<Omit<ErroredEnvelope, "error">> & {
  readonly error: WireDiagnostic;
};
type WireEnvelope = WireCompleted | WireErrored;

type WireStreamEvent<E = StreamEvent> = E extends { readonly kind: "result" }
  ? Omit<E, "envelope"> & { readonly envelope: WireEnvelope }
  : E extends { readonly kind: "remediation" }
    ? Omit<E, "action"> & { readonly action: WireNextAction }
    : E;

export const nextActionMatches: Equal<
  typeof nextActionType.infer,
  WireNextAction
> = true;

export const diagnosticMatches: Equal<
  typeof diagnosticType.infer,
  WireDiagnostic
> = true;

export const envelopeMatches: Equal<typeof envelopeType.infer, WireEnvelope> =
  true;

export const knownStreamEventMatches: Equal<
  typeof knownStreamEventType.infer,
  WireStreamEvent
> = true;

export const unknownStreamEventMatches: Equal<
  typeof unknownStreamEventType.infer,
  {
    readonly kind: string;
    readonly commandId: string;
    readonly timestamp: string;
  }
> = true;

export const streamEventMatches: Equal<
  typeof streamEventType.infer,
  WireStreamEvent | typeof unknownStreamEventType.infer
> = true;

type WireCommandList = Omit<CommandList, "sharedFlags" | "commands"> & {
  readonly sharedFlags: readonly WireFlag[];
  readonly commands: readonly (Omit<
    CommandListEntry,
    "kind" | "flags" | "positionals"
  > & {
    readonly kind: string;
    readonly flags: readonly WireFlag[];
    readonly positionals: readonly (Omit<CommandListPositional, "type"> & {
      readonly type: string;
    })[];
  })[];
};
type WireFlag = Omit<CommandListFlag, "type"> & { readonly type: string };

export const commandListMatches: Equal<
  typeof commandListType.infer,
  WireCommandList
> = true;

export const telemetryStatusMatches: Equal<
  typeof telemetryStatusResultType.infer,
  TelemetryStatus
> = true;

export const telemetryPreferenceMatches: Equal<
  typeof telemetryPreferenceResultType.infer,
  TelemetryPreference
> = true;

// The comparison is not vacuous: a field missing on either side fails.
export const missingFieldFails: Equal<
  typeof diagnosticType.infer,
  Omit<WireDiagnostic, "summary">
> = false;

export const commandListMissingFieldFails: Equal<
  typeof commandListType.infer,
  Omit<CommandList, "sharedFlags">
> = false;
