import { useCallback, useEffect, useRef, useState } from 'react';
import { createWorktree, fetchWorktreeProgress, type CreateWorktreeRequest, type CreateWorktreeResponse } from '../api/panes.js';
import type { SetupLogLine, SetupProgress } from '../../../core/api-types.js';

/**
 * Worktrees being made in the background. A big group takes half a minute and
 * more (a fetch, pull and `worktree add` per repo), so New worktree doesn't wait
 * for it: Create hands the request here and the dialog closes. Each creation
 * shows in the rail as a row with a bar until its session exists; what it is
 * doing is asked of the server under the creation's own id (setup-progress.ts).
 * Kept in this window only: reloaded, the row is gone, and the session appears
 * in the rail when the server is done.
 */

export interface Creation {
  opId: string;
  target: string;
  branch: string;
  progress: Partial<SetupProgress> | null;
}

export const CREATION_POLL_MS = 400;

/** The row's name: "mobile · feat/csv-export"; the project alone when it has no branch (its own checkout). Pure. */
export function creationTitle(c: Pick<Creation, 'target' | 'branch'>): string {
  return c.branch ? `${c.target} · ${c.branch}` : c.target;
}

/** The headline under the name: "Creating worktree for api (3 of 12 done)"; no count before a repo's turn has come. Pure. */
export function progressLabel(p: Partial<SetupProgress> | null): string {
  const text = p?.text?.trim() || 'Creating the worktree';
  return p?.total && p.total > 1 && p.done !== undefined ? `${text} (${p.done} of ${p.total} done)` : text;
}

/** The mark before a log line: a repo starting, something finished, a problem, or nothing. Pure. */
export function logMark(kind: SetupLogLine['kind']): string {
  return kind === 'done' ? '✓' : kind === 'step' ? '▸' : kind === 'warn' ? '!' : '·';
}

/**
 * How far along, 0 to 1, for the bar: each repo whose worktree is made is 1/N (10 repos: 10% each). Null when it can't be
 * told (a single repo, or before the first repo's turn: the fetch and the preparing), and the bar then just moves. Pure.
 */
export function creationFraction(p: Partial<SetupProgress> | null): number | null {
  if (!p?.total || p.total < 2 || p.done === undefined) return null;
  return Math.min(1, p.done / p.total);
}

interface Handlers {
  /** The server made it (`res.startError`: Claude didn't start). */
  onDone: (c: Creation, res: CreateWorktreeResponse) => void;
  onFail: (c: Creation, message: string) => void;
}

interface Seams {
  create?: typeof createWorktree;
  load?: typeof fetchWorktreeProgress;
  pollMs?: number;
}

/** The creations in flight, and `start` to begin one (it returns the creation's id). */
export function useCreations(handlers: Handlers, seams: Seams = {}) {
  const { create = createWorktree, load = fetchWorktreeProgress, pollMs = CREATION_POLL_MS } = seams;
  const [creations, setCreations] = useState<Creation[]>([]);
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const seamsRef = useRef({ create, load });
  seamsRef.current = { create, load };

  const start = useCallback((req: CreateWorktreeRequest): string => {
    const c: Creation = { opId: crypto.randomUUID(), target: req.target, branch: req.branch, progress: null };
    setCreations((list) => [...list, c]);
    const settle = () => setCreations((list) => list.filter((x) => x.opId !== c.opId));
    seamsRef.current.create({ ...req, opId: c.opId }).then(
      (res) => {
        settle();
        handlersRef.current.onDone(c, res);
      },
      (err: Error) => {
        settle();
        handlersRef.current.onFail(c, err.message);
      },
    );
    return c.opId;
  }, []);

  // While any is open, ask what each is doing.
  const active = creations.length > 0;
  const idsRef = useRef<string[]>([]);
  idsRef.current = creations.map((c) => c.opId);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      for (const opId of idsRef.current)
        seamsRef.current.load(opId).then(
          (progress) => setCreations((list) => list.map((x) => (x.opId === opId ? { ...x, progress } : x))),
          () => {
            /* no answer: the row keeps what it had */
          },
        );
    }, pollMs);
    return () => clearInterval(timer);
  }, [active, pollMs]);

  return { creations, start };
}
