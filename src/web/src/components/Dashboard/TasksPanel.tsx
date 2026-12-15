import { withKey } from '../../state/keyboard.js';
import { useEffect, useRef } from 'react';
import type { TaskItem } from '../../api/panes.js';
import { TasksTab } from './tabs/TasksTab.js';
import { focusStep, menuStep } from '../../ui/Menu.js';

/** Its Add field. */
const ADD_FIELD = '.wd-task-add input';

/**
 * "Tasks" in the top bar: your to-do list (`dirigent todo`) in a small panel
 * under it, rather than a page of its own. Picking a task starts a
 * worktree for it. Esc or a click elsewhere closes it; `g t` toggles it.
 *
 * Opened, the keyboard is in its Add field (opened by a key, it was in the terminal); ↓/↑ (and j/k off the field)
 * move through the tasks, Enter edits one, Tab reaches its → worktree.
 */
export function TasksPanel({
  open,
  onOpenChange,
  onPick,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (task: TaskItem) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const changeRef = useRef(onOpenChange);
  changeRef.current = onOpenChange;
  useEffect(() => {
    if (!open) return;
    const close = () => changeRef.current(false);
    const onKey = (e: KeyboardEvent) => {
      // A row's own menu or a task being edited takes Escape first; the Add field (where it opens) doesn't.
      const field = (e.target as HTMLElement).closest?.('input');
      if (e.key === 'Escape' && !document.querySelector('.wd-row-menu') && (!field || field.matches(ADD_FIELD))) close();
      const panel = ref.current?.querySelector<HTMLElement>('.wd-tasks-panel');
      if (!panel?.contains(document.activeElement) || document.querySelector('.wd-row-menu')) return;
      // In the Add field only the arrows move (j and k are typing there); never from a task being edited.
      const inAdd = document.activeElement === panel.querySelector(ADD_FIELD);
      if (document.activeElement?.classList.contains('wd-task-edit')) return;
      const step = inAdd ? (e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0) : menuStep(e);
      if (!step) return;
      const stops = [...panel.querySelectorAll<HTMLElement>(`${ADD_FIELD}, .wd-task-text`)];
      e.preventDefault();
      focusStep(stops, step);
    };
    // The keyboard goes to the Add field (after the key that opened it is done).
    const t = setTimeout(() => ref.current?.querySelector<HTMLElement>(`.wd-tasks-panel ${ADD_FIELD}`)?.focus(), 0);
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || (t as HTMLElement).closest?.('.wd-row-menu')) return;
      close();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onDown);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onDown);
    };
  }, [open]);
  return (
    <div className="wd-tasks-popover" ref={ref}>
      <button
        type="button"
        className={'wd-topnav-btn' + (open ? ' wd-topnav-btn-on' : '')}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={withKey('Your tasks', 'tasks.toggle')}
        onClick={() => onOpenChange(!open)}
      >
        Tasks
      </button>
      {open && (
        <div className="wd-tasks-panel" role="dialog" aria-label="Tasks" data-popover>
          <TasksTab
            onPick={(t) => {
              onOpenChange(false);
              onPick(t);
            }}
          />
        </div>
      )}
    </div>
  );
}
