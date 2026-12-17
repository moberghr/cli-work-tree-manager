import path from 'node:path';
import type { WorkConfig } from '../platform/config.js';
import { matchesAny, modeLabel, planModeFor } from './plan-mode.js';
import type { PlanMode, PlanRecord, PlanStatus } from './plan-types.js';

/**
 * The edit gate's decision: may a session's agent write this file now? Pure — the hook (`dirigent hook edit-gate`) reads
 * the session's plan record and the config and passes them in; this knows no agent (what the tool call's payload
 * holds, and how a refusal is said to the agent, are the adapter's: `AgentEvents.editGate`).
 *
 * The gate only ever refuses or stays silent, and the hook fails open (a broken hook must not stop every session's
 * edits): it is a control over the agent's habits, beside Claude Code's own permission prompts, never in their place.
 */

/** `unreadable`: the session's plan record is there but this work can't read it (plan-store.ts), so no approval is seen. */
export type GateDenial = 'no-plan' | 'in-review' | 'changes-asked' | 'unreadable';

type GateDecision = { allow: true } | { allow: false; why: GateDenial; dataModel: boolean };

const WHY: Record<PlanStatus, GateDenial | null> = {
  none: 'no-plan',
  review: 'in-review',
  changes: 'changes-asked',
  approved: null,
};

const caseBlind = (platform: NodeJS.Platform) => platform === 'darwin' || platform === 'win32';

/**
 * The deepest of `folders` that holds one of `files` (each absolute, resolved by the caller's path flavour; the same
 * file and folders in more than one form — as given, links followed), and the file's path relative to it; null when
 * none does. A separator boundary: `/a/b` holds `/a/b/x`, not `/a/bc`. The deepest is the shortest relative path, so
 * forms of different lengths (`/var/…` and `/private/var/…`) compare fairly.
 */
function holdingFolder(files: readonly string[], folders: readonly string[], platform: NodeJS.Platform): { rel: string } | null {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const key = (s: string) => (caseBlind(platform) ? s.toLowerCase() : s);
  // Compared, and cut, in the compared form: matching the patterns is case-blind anyway.
  let best: { rel: string } | null = null;
  for (const file of files) {
    const fileKey = key(file);
    for (const raw of folders) {
      if (!raw) continue;
      const folderKey = key(p.resolve(raw));
      const prefix = folderKey.endsWith(p.sep) ? folderKey : folderKey + p.sep;
      if (fileKey !== folderKey && !fileKey.startsWith(prefix)) continue;
      const rel = fileKey === folderKey ? '' : fileKey.slice(prefix.length);
      if (!best || rel.length < best.rel.length) best = { rel };
    }
  }
  return best;
}

/**
 * Whether the agent may write `filePath` now. Allowed when: the mode is `off`; the tool call names no file; the plan
 * is approved; the file is inside none of the session's folders (its scratch folder, where the plan itself is
 * written); in `data-model` mode, the file's path relative to its session folder matches none of `patterns`.
 * Otherwise refused, `why` from the plan's status (`unreadable`: the record couldn't be read, status taken as none).
 *
 * The path is resolved (`..` folded) and compared in two forms, as are the session's folders: as given, and through
 * `real` (links followed; for the file, its deepest existing ancestor's, since it may not exist yet) — a session
 * recorded under macOS's `/var` while the agent writes to `/private/var/…`, or a folder reached through a link, is
 * still held. Without `real` only the given forms are compared (pure callers, tests). A link inside the session's
 * folder that points out of it is still the agent's own file either way, and one outside pointing in is a write the
 * agent could as well make with a shell command, which the gate does not see.
 * `cwd`: what a relative path is relative to (the folder the tool ran in); Claude Code's tools give absolute ones.
 */
export function gateDecision(
  input: {
    mode: PlanMode;
    patterns: readonly string[];
    status: PlanStatus;
    filePath: string | null;
    sessionFolders: readonly string[];
    cwd?: string;
    /** The record is there but couldn't be read: refused as `unreadable` (the status is taken as none). */
    unreadable?: boolean;
    /** An absolute path with its links followed as far as it exists (the hook's: `realThroughExisting`). */
    real?: (p: string) => string;
  },
  platform: NodeJS.Platform = process.platform,
): GateDecision {
  if (input.mode === 'off') return { allow: true };
  if (!input.filePath?.trim()) return { allow: true };
  const status = input.unreadable ? 'none' : input.status;
  const byStatus = Object.prototype.hasOwnProperty.call(WHY, status) ? WHY[status] : 'no-plan';
  if (!byStatus) return { allow: true };
  const why: GateDenial = input.unreadable ? 'unreadable' : byStatus;
  const p = platform === 'win32' ? path.win32 : path.posix;
  const file = input.cwd ? p.resolve(input.cwd, input.filePath) : p.resolve(input.filePath);
  const real = input.real;
  const files = real ? [...new Set([file, real(file)])] : [file];
  const folders = real ? [...new Set(input.sessionFolders.flatMap((f) => (f ? [f, real(p.resolve(f))] : [])))] : input.sessionFolders;
  const held = holdingFolder(files, folders, platform);
  if (!held) return { allow: true };
  const dataModel = input.mode === 'data-model';
  if (dataModel && !matchesAny(held.rel, input.patterns)) return { allow: true };
  return { allow: false, why, dataModel };
}

/**
 * What the agent is told when an edit is refused: what to do next, in plain words. It holds no text a user or a plan
 * wrote — only the session's mode, in the settings' words.
 */
export function gateReason(d: { why: GateDenial; dataModel: boolean }, mode: PlanMode): string {
  const scope = d.dataModel
    ? ' Only data-model files (migrations, schema, entities) are held until the plan is approved; other files may be edited.'
    : '';
  const head = `Dirigent holds this edit: this session plans before it builds (plan mode: ${modeLabel(mode)}).${scope}`;
  switch (d.why) {
    case 'no-plan':
      return (
        `${head} Write your plan as JSON in a file outside the session's folders (your scratch folder): ` +
        '`dirigent plan schema` prints the format and an example, and the dirigent-plan skill explains it. ' +
        "Then run `dirigent plan submit <file>`, end your turn and wait: the user reviews it in Dirigent's Plan tab. " +
        'Do not write these files by other means meanwhile.'
      );
    case 'in-review':
      return (
        `${head} Your plan is with the user, in Dirigent's Plan tab: end your turn and wait for their approval or comments. ` +
        'If the plan itself must change, revise it and run `dirigent plan submit <file>` again (`dirigent plan schema` prints the format). ' +
        'Do not write these files by other means meanwhile.'
      );
    case 'changes-asked':
      return (
        `${head} The user asked for changes to your plan. Read their comments with \`dirigent plan status\`, ` +
        'reply in their threads, revise the plan (`dirigent plan schema` prints the format) and run `dirigent plan submit <file>` again; ' +
        'then end your turn and wait. Do not write these files by other means meanwhile.'
      );
    case 'unreadable':
      return (
        `${head} This session's plan record cannot be read by this version of Dirigent (written by a newer one?), so Dirigent ` +
        'cannot tell whether a plan was approved, and `dirigent plan submit` cannot replace it. End your turn and tell the user: ' +
        "they can update Dirigent, or turn the plan mode off in Dirigent's settings. Do not write these files by other means meanwhile."
      );
  }
}

/**
 * The gate for one tool call, from what the hook read: the session's plan record (null: none; `'unreadable'`: there
 * but this work can't read it — the repo's or global mode holds, as with no record, and the refusal says why), the
 * config, the session's repo aliases and folders, and the file the call would write. Pure; `editGate` is what the
 * hook asks (`real`: see `gateDecision`).
 */
export function editGate(
  input: {
    record: PlanRecord | null | 'unreadable';
    config: WorkConfig | null | undefined;
    aliases: readonly string[];
    sessionFolders: readonly string[];
    filePath: string | null;
    cwd?: string;
    real?: (p: string) => string;
  },
  platform: NodeJS.Platform = process.platform,
): { allow: true } | { allow: false; reason: string } {
  const record = input.record === 'unreadable' ? null : input.record;
  const { mode, patterns } = planModeFor(record, input.config, input.aliases);
  const d = gateDecision(
    {
      mode,
      patterns,
      status: record?.status ?? 'none',
      filePath: input.filePath,
      sessionFolders: input.sessionFolders,
      cwd: input.cwd,
      unreadable: input.record === 'unreadable',
      ...(input.real ? { real: input.real } : {}),
    },
    platform,
  );
  return d.allow ? d : { allow: false, reason: gateReason(d, mode) };
}
