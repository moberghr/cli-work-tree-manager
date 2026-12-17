import chalk from 'chalk';
import { configDirShown } from '../core/platform/config-dir.js';
import type { CommandModule } from 'yargs';
import { loadConfig } from '../core/platform/config.js';
import { loadHistory } from '../core/sessions/history.js';
import { jiraWorklogPoster, loggedDays, logWorkDay, worklogPlan, worklogSettings, worklogToken } from '../core/jira/jira-worklog.js';
import { sessionIdFor } from '../core/sessions/session-id.js';
import { sessionWorkTime } from '../core/conversations/work-time-source.js';
import { dayKey, formatWorked, worklogTime } from '../core/conversations/work-time-view.js';
import { sessionFromArgs, sessionPositionals } from './shared/session-arg.js';
import { timeGraphCommand } from './shared/time-graph.js';
import { timeTempoCommand } from './shared/time-tempo.js';

/**
 * `dirigent time` — how long a session's Claude worked (work-time.ts), per day;
 * `--all` this week (or `--days N`) across every session; `--log` writes a
 * day of it to the session's Jira issue as a worklog (jira-worklog.ts) — under the `dirigent review submit` rule
 * (security.md §1.7): without `--yes` it prints what would be written and a token of it, and writes nothing;
 * `--yes <token>` writes it only while that is still what would go. `tempo` and `graph`: connecting the Time tab's
 * Tempo and Outlook & Teams (time-tempo.ts, time-graph.ts).
 */
export const timeCommand: CommandModule = {
  command: 'time [target] [branch]',
  describe:
    "How long sessions' Claude worked: one session per day, or --all (a weekly report); --log writes a day to Jira " +
    '(without --yes: what it would write and its token; for an agent, --yes <token> only once the user said yes to that). ' +
    'tempo | graph: connect the Time tab to Tempo and to Outlook & Teams',
  builder: (yargs) =>
    sessionPositionals(yargs)
      .command(timeTempoCommand)
      .command(timeGraphCommand)
      .option('all', { type: 'boolean', describe: 'Every session, the last --days days (default 7)' })
      .option('days', { type: 'number', default: 7, describe: 'With --all: how many days back' })
      .option('log', { type: 'boolean', describe: "Write a day's work to the session's Jira issue as a worklog (what isn't logged yet)" })
      .option('day', { type: 'string', describe: 'With --log: which day (YYYY-MM-DD; default: the latest it worked)' })
      .option('yes', {
        type: 'string',
        describe: 'With --log: write it — the token the preview printed (refused if what would be written changed since)',
      })
      .conflicts('all', 'log'),
  handler: async (argv) => {
    if (argv.all) {
      const days = Math.max(1, Math.min(31, Number(argv.days) || 7));
      const since = dayKey(Date.now() - (days - 1) * 86_400_000);
      const rows: Array<{ name: string; ms: number; jira?: string }> = [];
      for (const s of loadHistory()) {
        const t = await sessionWorkTime(s);
        const ms = t.byDay.filter((d) => d.day >= since).reduce((n, d) => n + d.ms, 0);
        if (ms >= 60_000)
          rows.push({ name: `${s.target} · ${s.title ? s.title : s.branch}`, ms, ...(s.issueKey ? { jira: s.issueKey } : {}) });
      }
      rows.sort((a, b) => b.ms - a.ms);
      if (rows.length === 0) console.log(chalk.gray(`No Claude work in the last ${days} days.`));
      for (const r of rows) console.log(`${formatWorked(r.ms).padStart(7)}  ${r.name}${r.jira ? chalk.gray(`  ${r.jira}`) : ''}`);
      if (rows.length) console.log(chalk.bold(`${formatWorked(rows.reduce((n, r) => n + r.ms, 0)).padStart(7)}  in all (since ${since})`));
      return;
    }
    const s = sessionFromArgs(argv);
    if (!s) return;
    const id = sessionIdFor(s);
    const time = await sessionWorkTime(s);
    if (argv.log) {
      const settings = worklogSettings(loadConfig());
      if (!settings) {
        console.error(
          chalk.red(
            'Jira worklogs are not set up: add jiraWorklog { site, email } to ' +
              configDirShown() +
              '/config.json and put an API token in JIRA_API_TOKEN.',
          ),
        );
        process.exitCode = 1;
        return;
      }
      if (!s.issueKey) {
        console.error(chalk.red('This session has no Jira issue (dirigent tree … --issue-key KEY).'));
        process.exitCode = 1;
        return;
      }
      const day = typeof argv.day === 'string' ? time.byDay.find((d) => d.day === argv.day) : time.byDay[0];
      if (!day) {
        console.error(chalk.red('No work that day to log.'));
        process.exitCode = 1;
        return;
      }
      const plan = worklogPlan(id, s.issueKey, day.day, day.ms);
      if (plan.more <= 0) {
        console.error(
          chalk.red(plan.already ? `Already logged (${worklogTime(plan.already * 1000)} on ${day.day}).` : 'No work that day to log.'),
        );
        process.exitCode = 1;
        return;
      }
      const token = worklogToken(settings, id, plan);
      const given = typeof argv.yes === 'string' ? argv.yes.trim() : '';
      const what = `In Jira (${settings.site}, as ${settings.email}): ${worklogTime(plan.more * 1000)} on ${s.issueKey} for ${day.day}${plan.already ? ` (on top of ${worklogTime(plan.already * 1000)} logged)` : ''}`;
      if (given !== token) {
        const how = `dirigent time ${s.target} ${s.branch} --log --day ${day.day} --yes ${token}`;
        console.log(what);
        console.log(`Token: ${token}`);
        if (argv.yes === undefined) return void console.log(chalk.yellow(`\nNothing logged. Once the user says yes to this: ${how}`));
        process.exitCode = 1;
        console.error(
          chalk.red(
            given
              ? `Nothing logged: what would be logged changed since token ${given}. This is what would go now; once the user says yes to it: ${how}`
              : `Nothing logged: --yes needs the token of the preview the user said yes to. Once they say yes to this: ${how}`,
          ),
        );
        return;
      }
      const r = await logWorkDay(id, s.issueKey, day.day, day.ms, jiraWorklogPoster(settings), new Date(), { expectMore: plan.more });
      if (!r.ok) {
        console.error(chalk.red(r.error));
        process.exitCode = 1;
        return;
      }
      console.log(chalk.green(r.text));
      return;
    }
    const logged = loggedDays(id);
    console.log(
      chalk.bold(
        `${s.target} · ${s.branch}: about ${formatWorked(time.workedMs)} of Claude work over ${time.prompts} prompt${time.prompts === 1 ? '' : 's'}`,
      ),
    );
    for (const d of time.byDay) {
      const l = logged[d.day];
      console.log(
        `  ${d.day}  ${formatWorked(d.ms).padStart(7)}${l ? chalk.gray(`  logged ${worklogTime(l.seconds * 1000)} on ${l.issueKey}`) : ''}`,
      );
    }
    console.log(chalk.gray('  (the time between its steps, at most 15 minutes each: your reading and typing is not counted)'));
  },
};
