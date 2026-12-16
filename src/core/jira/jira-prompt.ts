/**
 * The first message of a session started from a Jira issue — by you (the
 * Jira tab fills the New worktree dialog with it) or by the Jira watch.
 * Pure: the SPA imports it.
 */
/** The issue fields it uses (jira.ts's JiraIssue has them; kept here so the SPA can import this). */
export interface PromptIssue {
  key: string;
  summary: string;
  issuetype: string;
  priority: string;
  url: string;
}

/** The branch a session for an issue is made on. */
export const branchFor = (issue: Pick<PromptIssue, 'key'>): string => `feat/${issue.key}`;

/**
 * A session is the issue's when it carries its key, or sits on its branch
 * (`dirigent tree api feat/PAY-12` without --issue-key): the Jira watch skips
 * such an issue, and Start links to that session instead of offering Start.
 */
export function sessionIsForIssue(s: { branch: string; issueKey?: string }, issue: Pick<PromptIssue, 'key'>): boolean {
  return s.issueKey === issue.key || s.branch === branchFor(issue);
}

export function jiraPrompt(issue: PromptIssue, opts: { automatic?: boolean } = {}): string {
  const lines = [
    `Work on ${issue.key}: ${issue.summary}`,
    '',
    `The issue (${issue.issuetype}, ${issue.priority}): ${issue.url}`,
    'Read it first; ask me if the scope is unclear before changing code.',
  ];
  if (opts.automatic) {
    lines.push(
      '',
      "This session was started automatically when the issue was assigned to me (Dirigent's Jira watch picked this repository). If the issue doesn't belong here, don't start: say so on a line beginning with DECISION NEEDED:, and where you think it belongs.",
    );
  }
  return lines.join('\n');
}
