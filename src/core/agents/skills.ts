import fs from 'node:fs';
import { packageRoot } from '../platform/package-root.js';
import path from 'node:path';
import { knownAgents } from './index.js';
import type { AgentAdapter } from './types.js';

/**
 * work's skills — how to use `dirigent` (dirigent-sessions) and `wd -c` (dg-review) —
 * are SKILL.md folders under plugins/dirigent/skills, the Agent Skills
 * format. Each agent's adapter makes them available its own way
 * (types.ts `AgentSkills`; Claude's: its plugin marketplace). Run at npm
 * install (scripts/postinstall.mjs → dist/install-skills-bin.js) and by the
 * desktop app's first start; `dirigent install-skills` by hand.
 */

/** The shipped skills folder: plugins/ beside dist/ in the package (or in this repo, in dev). */
export function skillsDir(): string | null {
  const root = packageRoot();
  const dir = root ? path.join(root, 'plugins', 'dirigent', 'skills') : null;
  return dir && fs.existsSync(path.join(dir, 'dirigent-sessions', 'SKILL.md')) ? dir : null;
}

/**
 * The dirigent-sessions skill's text, without its frontmatter (null: not shipped here, unreadable). Every work session's
 * agent is given it when its conversation starts (asked for: "can we load the work commands knowledge in every work
 * claude session?" — a skill is read only when the agent thinks to, and coordinators guessed at `dirigent` instead).
 */
export function workSessionsSkillText(dir: string | null = skillsDir()): string | null {
  if (!dir) return null;
  try {
    const raw = fs.readFileSync(path.join(dir, 'dirigent-sessions', 'SKILL.md'), 'utf8');
    return raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim() || null;
  } catch {
    return null;
  }
}

export interface SkillsInstall {
  agent: string;
  ok: boolean;
  message: string;
}

/** Give every agent work knows that can take skills the shipped ones. Never throws: each agent's outcome is reported. */
export async function installSkills(agents: AgentAdapter[] = knownAgents(), dir: string | null = skillsDir()): Promise<SkillsInstall[]> {
  const out: SkillsInstall[] = [];
  for (const a of agents) {
    if (!a.skills) continue;
    // A missing folder is each agent's to judge: Claude's come from its marketplace, not from here.
    try {
      out.push({ agent: a.name, ...(await a.skills.install({ skillsDir: dir })) });
    } catch (err) {
      out.push({ agent: a.name, ok: false, message: (err as Error).message });
    }
  }
  return out;
}
