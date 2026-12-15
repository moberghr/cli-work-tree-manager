import { useMemo } from 'react';
import type { RepoData } from '../../api/client.js';
import { anchorFor, buildTree, flattenTreeFiles } from '../../utils/tree.js';
import { DiffFile } from './DiffFile.js';
import { overBudget } from '../../utils/diff-budget.js';

interface Props {
  repo: RepoData;
  /** Globally-unique starting index for anchor ids across all repos in the session. */
  startIndex: number;
  /** Render with the review overlay (clickable line numbers, inline composers, comments). */
  review?: boolean;
  /** Paths of files in this repo currently marked viewed. */
  viewedPaths?: Set<string>;
  /** Called when the user toggles a file's viewed checkbox. */
  onToggleViewed?: (path: string, next: boolean) => void;
}

export function DiffRepo({ repo, startIndex, review, viewedPaths, onToggleViewed }: Props) {
  // Render files in the same directory-grouped, alphabetical order the
  // sidebar tree uses (GitHub-style) so the left tree and the right diff
  // list read top-to-bottom in lockstep. Each leaf keeps its ORIGINAL anchor
  // index (`startIndex + position in repo.files`) — the tree assigns the same
  // index via buildTree, so the tree↔diff anchor links stay correct even
  // though the visual order differs from git's raw diff order.
  //
  // Memoized on (files, startIndex): ReviewApp re-renders on every scrollspy
  // tick, and rebuilding the whole tree each time is wasted work for a large
  // diff. Mirrors FileTree, which memoizes the same buildTree call. The hook
  // runs before the empty-list early return (rules of hooks).
  const ordered = useMemo(() => flattenTreeFiles(buildTree(repo.files, startIndex)), [repo.files, startIndex]);
  // A huge diff draws its first DIFF_DRAW_BUDGET_LINES changed lines; the rest wait for "Load diff" (diff-budget.ts).
  const waiting = useMemo(() => overBudget(ordered.map((l) => l.file)), [ordered]);
  if (repo.files.length === 0) {
    return (
      <div className="wd-web-empty">
        No changes in <code>{repo.name}</code>.
      </div>
    );
  }
  return (
    <div className="wd-repo-files">
      {ordered.map((leaf) => (
        <DiffFile
          key={leaf.file.path}
          file={leaf.file}
          anchor={anchorFor(leaf.index)}
          review={review}
          repo={repo.name}
          viewed={viewedPaths?.has(leaf.file.path)}
          onToggleViewed={onToggleViewed ? (next: boolean) => onToggleViewed(leaf.file.path, next) : undefined}
          deferred={waiting.has(leaf.file.path) ? 'Not drawn: this diff is too large to show at once.' : undefined}
        />
      ))}
    </div>
  );
}
