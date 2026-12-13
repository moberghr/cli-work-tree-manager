import type { ReactNode } from 'react';
import type { PlanRevisionWire } from '../../api/client.js';
import type { PlanWire } from '../../../../core/plan/plan-types.js';
import type { PlanTone } from '../../state/plan/common.js';
import { REOPEN_LABEL, approvedLine, requestChangesLabel, reopenTitle, revisionLabel, statusBadge } from '../../state/plan/header.js';
import { Badge, Button, PageHeader, Select, type BadgeTone } from '../../ui/index.js';
import { timeAgo } from '../../utils/time.js';

const BADGE_TONE: Record<PlanTone, BadgeTone> = { review: 'review', warn: 'warn', ok: 'ok', neutral: 'neutral' };

/** What the tab is busy doing (one action at a time). */
export type PlanBusy = 'approve' | 'changes' | 'mode' | 'critic' | 'revision' | null;

/**
 * The Plan tab's header: the title and status (or the approval, said plainly), the revision to read, the mode select,
 * Copy as Markdown, and the plan's actions — Request changes and Approve while it is in review, Reopen once approved.
 * It holds no state: the tab passes what it shows and what each button does.
 */
export function PlanHeader({
  wire,
  shown,
  approvedNow,
  reading,
  archived,
  readOnly,
  stale,
  busy,
  copied,
  hint,
  modeSelect,
  onReadRevision,
  onCopy,
  onReopen,
  onRequestChanges,
  onApprove,
}: {
  wire: PlanWire;
  /** The revision shown: the current one, or an earlier one being read. */
  shown: PlanRevisionWire | NonNullable<PlanWire['current']>;
  approvedNow: PlanWire['approved'] | null;
  reading: boolean;
  archived: boolean;
  readOnly: boolean;
  stale: boolean;
  busy: PlanBusy;
  copied: 'ok' | 'failed' | null;
  hint: string;
  modeSelect: ReactNode;
  onReadRevision(n: number): void;
  onCopy(): void;
  onReopen(): void;
  onRequestChanges(): void;
  onApprove(): void;
}) {
  const cur = wire.current;
  if (!cur) return null;
  const latest = wire.revisions.length ? wire.revisions[wire.revisions.length - 1].n : cur.rev;
  const badge = statusBadge(wire.status);
  return (
    <PageHeader
      compact
      title={shown.plan.title}
      meta={
        approvedNow ? (
          <span className="plan-approved-line plan-status">{approvedLine(approvedNow.rev, timeAgo(approvedNow.at))}</span>
        ) : (
          <>
            <Badge kind="status" tone={BADGE_TONE[badge.tone]} className="plan-status">
              {badge.text}
            </Badge>
            {wire.revisions.length <= 1 && <span className="plan-quiet"> · revision {cur.rev}</span>}
          </>
        )
      }
    >
      {wire.revisions.length > 1 && (
        <Select
          compact
          aria-label="Revision to read"
          className="plan-revision"
          value={String(shown.rev)}
          disabled={busy === 'revision'}
          onChange={(e) => onReadRevision(Number(e.target.value))}
          title="Read an earlier revision of the plan (read only)"
        >
          {[...wire.revisions].reverse().map((r) => (
            <option key={r.n} value={r.n}>
              {revisionLabel(r.n, latest)}
              {r.n === cur.rev ? ' (current)' : ` · ${timeAgo(r.at)}`}
            </option>
          ))}
        </Select>
      )}
      <span className="plan-quiet plan-mode-label">Plan mode</span>
      {modeSelect}
      <Button
        size="sm"
        onClick={onCopy}
        title="The plan as Markdown — its data model as a Mermaid diagram, your answers — for a PR description"
      >
        {copied === 'ok' ? 'Copied' : copied === 'failed' ? "Couldn't copy" : 'Copy as Markdown'}
      </Button>
      {!archived && approvedNow && (
        <Button
          variant="link"
          tone="muted"
          className="plan-reopen"
          disabled={readOnly || stale || busy !== null || !wire.canRequestChanges}
          onClick={onReopen}
          title={reopenTitle(wire)}
        >
          {busy === 'changes' ? 'Sending…' : REOPEN_LABEL}
        </Button>
      )}
      {!archived && !approvedNow && (
        <Button
          size="sm"
          className="plan-request-changes"
          disabled={readOnly || stale || busy !== null || !wire.canRequestChanges}
          onClick={onRequestChanges}
          title="Send the plan back to the agent with your comments not sent yet (and the decisions you answered differently from its default)"
        >
          {busy === 'changes' ? 'Sending…' : requestChangesLabel(wire)}
        </Button>
      )}
      {!archived && !approvedNow && (
        // The reason Approve waits stays beside it: the two wrap onto the next line together.
        <span className="plan-approve-group">
          {hint && !reading && <span className="plan-approve-hint">{hint}</span>}
          <Button
            size="sm"
            variant="primary"
            className="plan-approve"
            disabled={readOnly || stale || busy !== null || !wire.canApprove}
            onClick={onApprove}
            title={wire.canApprove ? 'Approve this revision: the agent is told, and may edit files' : wire.blockers.join(' ')}
          >
            {busy === 'approve' ? 'Approving…' : 'Approve'}
          </Button>
        </span>
      )}
    </PageHeader>
  );
}
