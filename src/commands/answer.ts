import type { CommandModule } from 'yargs';
import { sessionIdFor } from '../core/sessions/session-id.js';
import { sessionFromArgs, sessionPositionals } from './shared/session-arg.js';
import { answerSession } from './shared/answer-session.js';

/**
 * `dirigent answer` — what a session's agent waits on: its permission prompt (--allow / --deny, the inbox's Allow / Deny)
 * or its question menu (--choose, one per question: an option's number, or your own words). Shown without a flag.
 * Answered through POST …/answer, which first checks its screen shows that very prompt or menu. Never put this on an
 * allow list: approving another agent's tool call is yours to say, so Claude Code should ask you every time.
 */
export const answerCommand: CommandModule = {
  command: 'answer [target] [branch]',
  describe: "Show what a session's agent waits on (a permission prompt or a question); --allow, --deny or --choose answers it",
  builder: (yargs) =>
    sessionPositionals(yargs)
      .option('allow', { type: 'boolean', default: false, describe: 'Approve the tool call it asks about' })
      .option('deny', { type: 'boolean', default: false, describe: 'Refuse it (the agent stops and waits for you)' })
      .option('choose', {
        type: 'string',
        array: true,
        describe: 'Its question: an option number, or your own words — once per question, in order',
      })
      .check((a) => !(a.allow && a.deny) || 'Either --allow or --deny, not both'),
  handler: async (argv) => {
    const s = sessionFromArgs(argv);
    if (!s) return;
    const id = sessionIdFor(s);
    const r = await answerSession(id, `${s.target} · ${s.branch}`, {
      allow: argv.allow === true,
      deny: argv.deny === true,
      choose: (argv.choose as string[] | undefined) ?? [],
    });
    if (!r.ok) process.exitCode = 1;
  },
};
