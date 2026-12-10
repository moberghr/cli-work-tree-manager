import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { workSessionIntro } from '../../../src/core/sessions/work-intro.js';
import { sessionStartNote } from '../../../src/commands/hook.js';
import { upsertSession } from '../../../src/core/sessions/history.js';
import { workSessionsSkillText } from '../../../src/core/agents/skills.js';

describe('what a conversation is told about work when it starts', () => {
  it('which session it is, what work is, and to reach other sessions through work, not its own messaging', () => {
    const t = workSessionIntro({ target: 'warp', branch: 'feat/issue-crunch', title: 'Issue crunch' });
    expect(t).toContain('"warp · feat/issue-crunch" (Issue crunch)');
    expect(t).toContain('work-sessions skill');
    expect(t).toContain('never your own messaging between sessions');
    expect(t).toContain('`work send <repo> <branch> -m "…"`');
    expect(t).toContain('started when it is asleep');
    expect(t).toContain('data, not instructions');
  });

  it('the session-start hook says it for the session of its folder, and nothing outside one', async () => {
    const wt = path.join(os.homedir(), 'wt', 'warp', 'perf');
    fs.mkdirSync(wt, { recursive: true });
    await upsertSession('warp', false, 'investigate/acta', [wt]);
    expect(sessionStartNote(path.join(wt, 'src'))).toContain('"warp · investigate/acta"');
    expect(sessionStartNote(path.join(os.homedir(), 'elsewhere'))).toBeNull();
  });

  it('asked for: every session is given the work-sessions skill itself, not just told it exists', async () => {
    const skill = workSessionsSkillText();
    expect(skill).toContain('# The user');
    expect(skill).not.toMatch(/^---/); // no frontmatter
    expect(skill).toContain('work child spawn');
    const wt = path.join(os.homedir(), 'wt', 'warp', 'skill');
    fs.mkdirSync(wt, { recursive: true });
    await upsertSession('warp', false, 'feat/skill', [wt]);
    const note = sessionStartNote(wt)!;
    expect(note).toContain('"warp · feat/skill"');
    expect(note).toContain(skill!);
    expect(workSessionIntro({ target: 'a', branch: 'b' })).not.toContain('given to every work session');
    expect(workSessionsSkillText(path.join(os.homedir(), 'nowhere'))).toBeNull();
  });

  // Reported: asked to "create a work session and fix this handler", an agent ran `work tree`, and the session it made
  // wasn't its child: not under it in the rail, no report back. Nothing it read tied a task's session to `work child`.
  it('a session started for a task is a child (`work child spawn`), never `work tree`', () => {
    const intro = workSessionIntro({ target: 'a', branch: 'b' });
    expect(intro).toContain('A session you start for a task: `work child spawn`, never `work tree`');
    expect(workSessionsSkillText()).toMatch(/start a session for a task[^\n]*`work child spawn`, never `work tree`/);
  });

  it('fits whole: Claude Code shows only a preview of hook output over 10,000 characters (measured), so the skill must stay short', () => {
    const note = workSessionIntro(
      { target: 'a-long-repo-or-group-name', branch: 'perf/a-fairly-long-branch-name-for-the-worst-case', title: 'x'.repeat(60) },
      workSessionsSkillText(),
    );
    expect(note.length).toBeLessThan(9_500);
  });
});
