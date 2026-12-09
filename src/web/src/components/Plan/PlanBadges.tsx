import type { EntityChange } from '../../../../core/plan/plan-types.js';
import type { PlanMark } from '../../state/plan/common.js';
import { Badge, type BadgeTone } from '../../ui/index.js';

/**
 * The Plan tab's two small labels, shared by its sections (the tab, the data model, the code…): a leaf module, so a
 * section can use them without importing the tab that places it (no import cycles: tests/architecture).
 */

const CHANGE_TONE: Record<EntityChange, BadgeTone> = { new: 'ok', changed: 'warn', removed: 'danger', existing: 'neutral' };

/**
 * What the diff since the revision before says about an element: new or changed in this revision. In the app's blue,
 * so it never reads as what the plan does to the element (new green, changed amber: `PlanChangeBadge`).
 */
export function PlanMarkBadge({ mark }: { mark: PlanMark | undefined }) {
  if (!mark) return null;
  return (
    <Badge kind="status" tone="accent" className="plan-mark" title="Since the revision before">
      {mark === 'added' ? 'new in this revision' : 'changed in this revision'}
    </Badge>
  );
}

/** What the plan does to an entity, a field, a file: new, changed, removed (existing says nothing). */
export function PlanChangeBadge({ change }: { change: EntityChange | undefined }) {
  if (!change || change === 'existing') return null;
  return (
    <Badge kind="status" tone={CHANGE_TONE[change]} className="plan-change">
      {change}
    </Badge>
  );
}
