/**
 * Dirigent's mark: a d that is a half note, its stem a baton, the cue at its tip (docs/assets/dirigent-mark.svg).
 * This is the heavier cut for small sizes (stroke 16, cue radius 12: branding.md), drawn in `currentColor` with the
 * cue in the brand's coral — the top bar's brand at 18 px. `quiet`: nothing waits for you, so the cue is an empty
 * ring in the mark's own colour, the page showing through it (the Inbox's empty state).
 */
export function Mark({ size, quiet = false, className }: { size: number; quiet?: boolean; className?: string }) {
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} aria-hidden="true" className={className}>
      <ellipse cx="45" cy="83" rx="27" ry="19" transform="rotate(-24 45 83)" fill="none" stroke="currentColor" strokeWidth="16" />
      <path d="M62 91 78 82 101 13 92 11z" fill="currentColor" />
      {quiet ? (
        <circle cx="96.5" cy="12" r="9.5" fill="var(--bg)" stroke="currentColor" strokeWidth="5" />
      ) : (
        <circle cx="96.5" cy="12" r="12" fill="#ff7a5c" />
      )}
    </svg>
  );
}
