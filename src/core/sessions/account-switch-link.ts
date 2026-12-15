import type { Restarter } from '../pty/agent-restart.js';
import type { AccountSwitcher } from './account-switch.js';

/**
 * How dirigent web ties the switch of account (account-switch.ts) to the agent restarter, so the two never restart one agent
 * twice: a switch drops an agent restart waiting for the same turn, and an agent restart asked for while a switch runs is
 * folded into it. Made before either exists (each needs the other's half at construction), then `connect`ed.
 */
export function createAccountSwitchLink() {
  let restarter: Pick<Restarter, 'turnEnded' | 'retry' | 'cancel'> | null = null;
  let switcher: Pick<AccountSwitcher, 'restartsAnyway'> | null = null;
  return {
    connect(r: NonNullable<typeof restarter>, s: NonNullable<typeof switcher>): void {
      restarter = r;
      switcher = s;
    },
    /** The agent restarter's `foldedInto`: a switch being done restarts it anyway. */
    foldedInto: (id: string): string | null => {
      const to = switcher?.restartsAnyway(id) ?? null;
      return to === null ? null : `its switch to the ${to || 'other'} account`;
    },
    /** The switcher's `cancelRestart`. */
    cancelRestart: (id: string): boolean => restarter?.cancel(id) ?? false,
    /** A session's turn ended: a restart that waited for it goes now (after its hooks have run). */
    turnEnded(id: string): void {
      restarter?.turnEnded(id);
    },
    /** The sweep: the restarts waiting on a turn whose end no hook reported. Never rejects. */
    async retry(): Promise<void> {
      await restarter?.retry().catch(() => {});
    },
  };
}

export type AccountSwitchLink = ReturnType<typeof createAccountSwitchLink>;
