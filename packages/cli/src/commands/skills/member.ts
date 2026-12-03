import path from "node:path";
import type { Diagnostic } from "@prisma/cli-engine/protocol";
import type { MemberLeftovers } from "../../lib/skills/member-leftovers";

/**
 * What `skills list` and `skills sync` say, run inside a workspace
 * member, about what an earlier CLI left there. Neither removes
 * anything: the user decides.
 */
export function memberLeftoverDiagnostics(
  leftovers: MemberLeftovers,
  root: string,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const copies = leftovers.copies.flatMap((copy) =>
    copy.dirs.map((dir) => path.join(leftovers.member, dir, copy.skill)),
  );
  if (copies.length > 0) {
    diagnostics.push({
      code: "SKILLS.MEMBER_LEFTOVER",
      severity: "warn",
      summary: `${capitalize(describeCopies(copies))} that an earlier CLI synced into this workspace member ${copies.length === 1 ? "is" : "are"} no longer updated; the skills now live at the workspace root, ${root}.`,
      nextActions: [
        {
          kind: "user-choice",
          label: `Delete ${copies.length === 1 ? "it" : "them"}; agents started in this package should read the copies at the workspace root.`,
        },
      ],
      meta: { paths: copies },
    });
  }
  if (leftovers.optOutFile !== null) {
    diagnostics.push({
      code: "SKILLS.MEMBER_LEFTOVER",
      severity: "warn",
      summary: `${leftovers.optOutFile} has no effect inside a workspace member; the skills check reads the opt-out at the workspace root, ${root}.`,
      nextActions: [
        {
          kind: "user-choice",
          label:
            "Delete the file, and run skills sync --disable if the check should stay off for the whole workspace.",
        },
      ],
      meta: { paths: [leftovers.optOutFile] },
    });
  }
  if (leftovers.postinstallHook) {
    diagnostics.push(memberHookLeftoverDiagnostic(leftovers.member, root));
  }
  return diagnostics;
}

/** Also what `init` says in a member whose postinstall runs skills sync. */
export function memberHookLeftoverDiagnostic(
  member: string,
  root: string,
): Diagnostic {
  const manifest = path.join(member, "package.json");
  return {
    code: "SKILLS.MEMBER_LEFTOVER",
    severity: "warn",
    summary: `The postinstall script in ${manifest} syncs skills, which now live at the workspace root, ${root}, so one postinstall hook in the root's package.json is enough.`,
    nextActions: [
      {
        kind: "user-choice",
        label:
          "Remove the skills sync from this package's postinstall script, and keep it in the workspace root's package.json.",
      },
    ],
    meta: { paths: [manifest] },
  };
}

function describeCopies(copies: readonly string[]): string {
  return copies.length === 1
    ? `the skill copy ${copies[0]}`
    : `${copies.length} skill copies (${copies.join(", ")})`;
}

function capitalize(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}
