import type {
  EntityChange,
  MemberChange,
  Plan,
  PlanMode,
  PlanSize,
  PlanStatus,
  PlanWire,
  SessionPlanWire,
} from '../../../../core/plan/plan-types.js';
import { type PlanTone, count } from './common.js';

/** PURE — The Plan tab's header: its label and status, the mode select, the size line, what holds Approve, the critic and delivery lines. */

/** What the Plan tab says beside its name, and in which tone: none without a plan. */
export function planTabMeta(row: SessionPlanWire | undefined | null): { text: string; tone: PlanTone } | undefined {
  if (!row) return undefined;
  if (row.status === 'review') return { text: 'to review', tone: 'review' };
  if (row.status === 'changes') return { text: 'changes asked', tone: 'neutral' };
  if (row.status === 'approved') return { text: 'approved', tone: 'ok' };
  return undefined;
}

/** The status as the header's badge says it. */
export function statusBadge(status: PlanStatus): { text: string; tone: PlanTone } {
  if (status === 'review') return { text: 'To review', tone: 'review' };
  if (status === 'changes') return { text: 'Changes asked', tone: 'neutral' };
  if (status === 'approved') return { text: 'Approved', tone: 'ok' };
  return { text: 'No plan', tone: 'neutral' };
}

/**
 * The modes as the settings name them (core/plan/plan-mode.ts `modeLabel`; the SPA imports only plan-types): the
 * wire says only the label of the mode that holds (`mode.label`), and the select lists all three.
 */
const MODE_LABELS: Record<PlanMode, string> = {
  off: 'Off',
  'data-model': 'When the data model is touched',
  always: 'Always',
};

const SOURCE_WORDS: Record<PlanWire['mode']['source'], string> = {
  session: 'this session',
  repo: 'repo setting',
  global: 'global setting',
  default: 'Dirigent’s default',
};

/**
 * The mode select's choices: Default — what it inherits and from where ("Default: when the data model is touched
 * (repo setting)") —, then the three modes. `value` is the select's: the session's own mode, else `default`.
 */
export function modeChoices(mode: PlanWire['mode']): {
  value: 'default' | PlanMode;
  options: Array<{ value: 'default' | PlanMode; label: string }>;
} {
  const what = mode.label.toLowerCase();
  const inherited =
    mode.own === null ? `Default: ${what} (${SOURCE_WORDS[mode.source] ?? mode.source})` : 'Default (the repo or global setting)';
  return {
    value: mode.own ?? 'default',
    options: [
      { value: 'default', label: inherited },
      { value: 'off', label: MODE_LABELS.off },
      { value: 'data-model', label: MODE_LABELS['data-model'] },
      { value: 'always', label: MODE_LABELS.always },
    ],
  };
}

/** A plan's size (core/plan/plan-wire.ts `planSize`, for a revision the wire gives no size for). */
export function planSizeOf(plan: Plan): PlanSize {
  const { entities, migration } = plan.dataModel;
  const files = new Map<string, MemberChange>();
  for (const b of plan.code.behaviours) for (const f of b.files) if (!files.has(f.path)) files.set(f.path, f.change);
  const changes = [...files.values()];
  const entitiesBy = (c: EntityChange) => entities.filter((e) => e.change === c).length;
  const filesBy = (c: MemberChange) => changes.filter((v) => v === c).length;
  return {
    entities: { total: entities.length, new: entitiesBy('new'), changed: entitiesBy('changed'), removed: entitiesBy('removed') },
    steps: { total: migration.length, destructive: migration.filter((s) => s.destructive).length },
    files: { total: files.size, new: filesBy('new'), changed: filesBy('changed'), removed: filesBy('removed') },
    decisions: plan.decisions.length,
    behaviours: plan.code.behaviours.length,
  };
}

/** `3 entities (1 new, 1 changed) · 2 migration steps (1 destructive) · 9 files (+5 ~4) · 4 decisions` — a part that is zero is left out. */
export function sizeLine(size: PlanSize): string {
  const { entities, steps, files } = size;
  const parts: string[] = [];
  if (entities.total > 0) {
    const by = (['new', 'changed', 'removed'] as const).filter((c) => entities[c] > 0).map((c) => `${entities[c]} ${c}`);
    parts.push(`${count(entities.total, 'entity', 'entities')}${by.length ? ` (${by.join(', ')})` : ''}`);
  }
  if (steps.total > 0)
    parts.push(`${count(steps.total, 'migration step')}${steps.destructive ? ` (${steps.destructive} destructive)` : ''}`);
  if (files.total > 0) {
    const marks = (
      [
        ['new', '+'],
        ['changed', '~'],
        ['removed', '−'],
      ] as const
    )
      .filter(([c]) => files[c] > 0)
      .map(([c, m]) => `${m}${files[c]}`);
    parts.push(`${count(files.total, 'file')}${marks.length ? ` (${marks.join(' ')})` : ''}`);
  }
  if (size.decisions > 0) parts.push(count(size.decisions, 'decision'));
  return parts.join(' · ');
}

/** What stands beside a disabled Approve: how many decisions wait, else the server's reason; empty when it can be taken. */
export function approveHint(wire: PlanWire): string {
  if (!wire.current || wire.canApprove) return '';
  const n = wire.unanswered.length;
  if (n > 0) return `Answer ${n === 1 ? 'the decision' : `${n} decisions`} first`;
  return wire.blockers.join(' ');
}

/** "Request changes (3)": with how many comments it would send. */
export function requestChangesLabel(wire: PlanWire): string {
  return wire.unsent > 0 ? `Request changes (${wire.unsent})` : 'Request changes';
}

/** The header once the plan is approved, said plainly: `Approved · revision 3 · 2 hours ago`. */
export function approvedLine(rev: number, ago: string): string {
  return `Approved · revision ${rev}${ago ? ` · ${ago}` : ''}`;
}

/** The approved plan's one action: send it back. Quieter than Request changes, since the agent is building. */
export const REOPEN_LABEL = 'Reopen with changes…';

/** What Reopen with changes… does (its tooltip), and why it waits when it can't be taken now. */
export function reopenTitle(wire: Pick<PlanWire, 'canRequestChanges'>): string {
  const what =
    'Sends the agent your comments not sent yet (and the answers that differ from its defaults), and holds its edits again until you approve a new revision';
  return wire.canRequestChanges ? `${what}.` : `${what}. Nothing to send yet: comment on the plan first.`;
}

/** Asked before an approved plan is reopened: what goes to the agent, and that its edits are held again. */
export function reopenQuestion(wire: Pick<PlanWire, 'unsent'>): string {
  const n = wire.unsent;
  const what = n > 0 ? `${count(n, 'comment')} ${n === 1 ? 'goes' : 'go'} to the agent` : 'Your answers go to the agent';
  return `Reopen the approved plan? ${what}, and its edits are held again until you approve its next revision.`;
}

/** "Revision 2 of 3". */
export function revisionLabel(n: number, latest: number): string {
  return `Revision ${n} of ${latest}`;
}

/** The critic's line: reading, done with its doubts, failed (with why: run it again), off; null when it never ran. */
export function criticLine(wire: PlanWire): { text: string; rerun: boolean; tone: PlanTone } | null {
  const c = wire.critic;
  if (!c) return null;
  if (c.status === 'running') return { text: 'A second agent is reading this plan…', rerun: false, tone: 'neutral' };
  if (c.status === 'failed')
    return { text: `A second agent could not read it: ${c.error ?? 'no reason given'}`, rerun: true, tone: 'warn' };
  if (c.status === 'off')
    return c.error
      ? { text: `The second read did not run: ${c.error}`, rerun: true, tone: 'warn' }
      : { text: 'No second agent reads plans (the critic is off in Settings).', rerun: true, tone: 'neutral' };
  const doubts = wire.threads.filter((t) => t.author === 'critic' && t.rev === c.rev).length;
  const rev = wire.current && c.rev !== wire.current.rev ? ` (revision ${c.rev})` : '';
  return {
    text: doubts
      ? `A second agent read this plan${rev} and had ${count(doubts, 'doubt')}.`
      : `A second agent read this plan${rev} and had no doubts.`,
    rerun: false,
    tone: doubts ? 'review' : 'ok',
  };
}

/** What an approval or a send-back says happened: the agent told, or (`delivered === false`) saved for when it runs. */
export function deliveryLine(what: 'approve' | 'changes', r: { rev: number; sent?: number; delivered?: boolean; held?: string }): string {
  if (r.held === 'typing' || r.held === 'draft')
    return 'Saved. Its terminal has a message you haven’t sent: the agent gets this with it, or once you clear it.';
  if (r.held) return 'Saved. Its prompt isn’t free right now (a dialog, or an older terminal host): the agent gets this as soon as it is.';
  if (r.delivered === false) return 'Saved. The agent is not running now: it gets this when it next starts or takes a turn.';
  if (what === 'approve') return `Revision ${r.rev} approved: the agent was told, and may edit now.`;
  const n = r.sent ?? 0;
  return `Sent back: ${n} comment${n === 1 ? '' : 's'} went to the agent with your answers. It revises and submits again.`;
}

/** The banner over a plan whose last refresh failed. */
export function staleLine(error: string): string {
  return `Could not refresh this plan: ${error}. What you see may be out of date.`;
}
