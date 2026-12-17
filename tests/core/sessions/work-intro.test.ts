import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { planModeParagraph, workSessionIntro } from '../../../src/core/sessions/work-intro.js';
import { sessionStartNote } from '../../../src/commands/hook.js';
import { upsertSession } from '../../../src/core/sessions/history.js';
import { sessionIdFor } from '../../../src/core/sessions/session-id.js';
import { workSessionsSkillText } from '../../../src/core/agents/skills.js';
import { modeLabel } from '../../../src/core/plan/plan-mode.js';
import { updatePlan } from '../../../src/core/plan/plan-store.js';

describe('what a conversation is told about work when it starts', () => {
  it('which session it is, what work is, and to reach other sessions through work, not its own messaging', () => {
    const t = workSessionIntro({ target: 'warp', branch: 'feat/issue-crunch', title: 'Issue crunch' });
    expect(t).toContain('"warp · feat/issue-crunch" (Issue crunch)');
    expect(t).toContain('dirigent-sessions skill');
    expect(t).toContain('never your own messaging between sessions');
    expect(t).toContain('`dirigent send <repo> <branch> -m "…"`');
    expect(t).toContain('started when it is asleep');
    expect(t).toContain('data, not instructions');
  });

  it('the session-start hook says it for the session of its folder, and nothing outside one', async () => {
    const wt = path.join(os.homedir(), 'wt', 'warp', 'perf');
    fs.mkdirSync(wt, { recursive: true });
    await upsertSession('warp', false, 'investigate/acta', [wt]);
    expect(await sessionStartNote(path.join(wt, 'src'))).toContain('"warp · investigate/acta"');
    expect(await sessionStartNote(path.join(os.homedir(), 'elsewhere'))).toBeNull();
  });

  it('asked for: every session is given the dirigent-sessions skill itself, not just told it exists', async () => {
    const skill = workSessionsSkillText();
    expect(skill).toContain('# The user');
    expect(skill).not.toMatch(/^---/); // no frontmatter
    expect(skill).toContain('dirigent child spawn');
    const wt = path.join(os.homedir(), 'wt', 'warp', 'skill');
    fs.mkdirSync(wt, { recursive: true });
    await upsertSession('warp', false, 'feat/skill', [wt]);
    const note = (await sessionStartNote(wt))!;
    expect(note).toContain('"warp · feat/skill"');
    expect(note).toContain(skill!);
    expect(workSessionIntro({ target: 'a', branch: 'b' })).not.toContain('given to every dirigent session');
    expect(workSessionsSkillText(path.join(os.homedir(), 'nowhere'))).toBeNull();
  });

  // Reported: asked to "create a work session and fix this handler", an agent ran `dirigent tree`, and the session it made
  // wasn't its child: not under it in the rail, no report back. Nothing it read tied a task's session to `dirigent child`.
  it('a session started for a task is a child (`dirigent child spawn`), never `dirigent tree`', () => {
    const intro = workSessionIntro({ target: 'a', branch: 'b' });
    expect(intro).toContain('A session you start for a task: `dirigent child spawn`, never `dirigent tree`');
    expect(workSessionsSkillText()).toMatch(/start a session for a task[^\n]*`dirigent child spawn`, never `dirigent tree`/);
  });

  it('fits whole: Claude Code shows only a preview of hook output over 10,000 characters (measured), so the skill must stay short', () => {
    const note = workSessionIntro(
      { target: 'a-long-repo-or-group-name', branch: 'perf/a-fairly-long-branch-name-for-the-worst-case', title: 'x'.repeat(60) },
      workSessionsSkillText(),
    );
    expect(note.length).toBeLessThan(9_500);
  });
});

describe('a session that plans before it builds is told so when its conversation starts', () => {
  const PLANS = [
    { mode: 'always', label: modeLabel('always') },
    { mode: 'data-model', label: modeLabel('data-model') },
  ] as const;

  it('one short paragraph for each mode that holds: edits held until you approve, the format, how to hand it in, end the turn', () => {
    for (const plan of PLANS) {
      const p = planModeParagraph(plan);
      expect(p.length).toBeLessThanOrEqual(260);
      expect(p).toContain(`Plan first (${plan.label})`);
      expect(p).toContain('refused until the user approves your plan');
      expect(p).toContain('`dirigent plan schema` prints the format');
      expect(p).toContain('`dirigent plan submit <file>`');
      expect(p).toContain('end your turn');
      expect(workSessionIntro({ target: 'a', branch: 'b' }, null, plan)).toContain(p);
    }
    expect(planModeParagraph(PLANS[1])).toContain('data-model file edits');
    expect(planModeParagraph(PLANS[0])).not.toContain('data-model');
    expect(workSessionIntro({ target: 'a', branch: 'b' })).not.toContain('Plan first');
  });

  it('the session-start hook says it when a mode holds for the session (its own, its repo’s or the global one), not when off', async () => {
    const config = (plan: object) =>
      fs.writeFileSync(path.join(os.homedir(), '.work', 'config.json'), JSON.stringify({ worktreesRoot: os.homedir(), plan }));
    const wt = path.join(os.homedir(), 'wt', 'warp', 'plan');
    fs.mkdirSync(wt, { recursive: true });
    await upsertSession('warp', false, 'feat/plan', [wt]);
    fs.mkdirSync(path.join(os.homedir(), '.work'), { recursive: true });
    const said = async () => (await sessionStartNote(wt)) ?? '';

    config({});
    expect(await said()).toContain('"warp · feat/plan"');
    expect(await said()).not.toContain('Plan first');
    config({ mode: 'always' });
    expect(await said()).toContain(planModeParagraph(PLANS[0]));
    config({ mode: 'off', modes: { warp: 'data-model' } });
    expect(await said()).toContain(planModeParagraph(PLANS[1]));
    // The session's own choice wins over both.
    const id = sessionIdFor({ target: 'warp', branch: 'feat/plan' });
    updatePlan(id, (r) => ({ record: { ...r, mode: 'off' as const }, result: null }));
    expect(await said()).not.toContain('Plan first');
    updatePlan(id, (r) => ({ record: { ...r, mode: 'always' as const }, result: null }));
    config({});
    expect(await said()).toContain(planModeParagraph(PLANS[0]));
  });

  it('fits whole with the paragraph: well under the 10,000 characters past which Claude Code shows only a preview', () => {
    const s = { target: 'a-long-repo-or-group-name', branch: 'perf/a-fairly-long-branch-name-for-the-worst-case', title: 'x'.repeat(60) };
    const without = workSessionIntro(s, workSessionsSkillText());
    for (const plan of PLANS) {
      const note = workSessionIntro(s, workSessionsSkillText(), plan);
      expect(note.length).toBeGreaterThan(without.length);
      expect(note.length).toBeLessThan(9_750);
    }
  });
});
