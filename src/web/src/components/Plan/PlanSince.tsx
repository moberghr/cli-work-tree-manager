import type { diffSummary } from '../../state/plan/diff.js';
import { Button, SectionTitle } from '../../ui/index.js';

/** "Since revision n": the diff as short rows — added, changed, removed — each element a button that brings it into view (a removed one is struck, it has no place in the plan). */
export function PlanSince({ since, focus }: { since: NonNullable<ReturnType<typeof diffSummary>>; focus: (anchor: string) => void }) {
  return (
    <div className="plan-since">
      <SectionTitle className="plan-since-title">Since revision {since.since}</SectionTitle>
      <ul className="plan-since-list">
        {since.rows.map((row) => (
          <li key={row.kind} className={`plan-since-row plan-since-${row.kind}`}>
            <span className="plan-since-kind">{row.kind === 'added' ? 'Added' : row.kind === 'changed' ? 'Changed' : 'Removed'}</span>
            <span className="plan-since-items">
              {row.items.map((item, i) => (
                <span key={item.id}>
                  {i > 0 && <span className="plan-quiet"> · </span>}
                  {row.kind === 'removed' ? (
                    <s>{item.label}</s>
                  ) : (
                    <Button variant="link" tone="inherit" onClick={() => focus(item.id)} title="Show it in the plan">
                      {item.label}
                    </Button>
                  )}
                </span>
              ))}
              {row.more > 0 && <span className="plan-quiet"> and {row.more} more</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
