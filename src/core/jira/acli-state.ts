import { oneLine, type ConnectionFix, type ConnectionState } from '../connections/connection-types.js';

/**
 * What `acli jira auth status` said, as a connection's state (`.claude/references/work/connections.md`). Pure.
 *
 * Only two of these are structural: the program not being there (ENOENT) and it not answering in time (killed by
 * the timeout). The rest is read from acli's own words, measured on 1.3.39 ("✗ Error: unauthorized: use 'acli jira
 * auth login' to authenticate", exit 1); a wording this doesn't know is `failed` with acli's first line shown,
 * never a guess.
 */

export interface AcliProbe {
  /** `state === 'connected'`: what the probe's older readers ask. */
  available: boolean;
  state: ConnectionState;
  /** `https://<site>`, or '' when it didn't say. */
  siteUrl: string;
  /** Signed in as, when it says. */
  account?: string;
  /** Why not, in one line; when connected, a note (an outdated acli). */
  detail?: string;
}

/** How a run of acli ended: what `execFile` hands back. */
export interface AcliRun {
  err: (Error & { code?: unknown; killed?: boolean; signal?: unknown }) | null;
  stdout: string;
  stderr: string;
}

const INSTALL_URL = 'https://developer.atlassian.com/cloud/acli/guides/install-acli/';
export const ACLI_LOGIN_ARGS = ['jira', 'auth', 'login', '--web'];
export const ACLI_LOGIN_COMMAND = `acli ${ACLI_LOGIN_ARGS.join(' ')}`;

/** acli's own line without its mark ("✗ Error: "). */
const said = (text: string): string => oneLine(text).replace(/^[^\w']*\s*(error:\s*)?/i, '');

const outdated = (text: string): string | undefined => {
  const m = /outdated version\s+(\S+?)\.?\s+Update to the latest version\s+(\S+?)\.?(\s|$)/i.exec(text);
  return m ? `acli ${m[1]} is outdated (latest ${m[2]})` : undefined;
};

export function acliState(run: AcliRun): AcliProbe {
  const text = `${run.stderr}\n${run.stdout}`;
  if (!run.err) {
    const site = /Site:\s+(\S+)/.exec(run.stdout);
    const who = /(?:Email|User|Account):\s+(\S+)/i.exec(run.stdout);
    const note = outdated(text);
    return {
      available: true,
      state: 'connected',
      siteUrl: site ? `https://${site[1]}` : '',
      ...(who ? { account: who[1] } : {}),
      ...(note ? { detail: note } : {}),
    };
  }
  const down = (state: ConnectionState, detail: string): AcliProbe => ({ available: false, state, siteUrl: '', detail });
  if (run.err.code === 'ENOENT' || /not found on PATH/.test(run.err.message)) return down('not-installed', 'acli is not installed');
  if (run.err.killed || run.err.code === 'ETIMEDOUT') return down('unreachable', 'acli did not answer in time');
  if (/unauthori[sz]ed|not logged in|not authenticated|auth login/i.test(text)) return down('signed-out', 'signed out');
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|no such host|dial tcp|network is unreachable|i\/o timeout/i.test(text))
    return down('unreachable', said(run.stderr || run.stdout) || 'the network refused');
  return down('failed', said(run.stderr || run.stdout) || said(run.err.message) || 'acli failed');
}

/** What puts Jira right in that state, or nothing (connected). */
export function jiraFix(state: ConnectionState): ConnectionFix | undefined {
  if (state === 'signed-out') return { command: ACLI_LOGIN_COMMAND, login: true };
  if (state === 'not-installed') return { link: { label: 'Install acli', href: INSTALL_URL } };
  if (state === 'unreachable' || state === 'failed') return { command: 'acli jira auth status' };
  return undefined;
}

/** Why Jira can't be asked, as a sentence's end ("signed out", "acli is not installed"). */
export const acliReason = (probe: Pick<AcliProbe, 'state' | 'detail'>): string =>
  probe.state === 'unreachable' ? `not reachable${probe.detail ? ` (${probe.detail})` : ''}` : (probe.detail ?? 'acli failed');

/**
 * Jira couldn't be asked: its state and fix beside the reason. The message is the reason alone ("Jira: signed
 * out") — no command in it: each caller words its own line and shows the fix its own way.
 */
export class AcliDownError extends Error {
  readonly state: ConnectionState;
  readonly detail: string | undefined;
  readonly fix: ConnectionFix | undefined;
  constructor(probe: Pick<AcliProbe, 'state' | 'detail'>) {
    super(`Jira: ${acliReason(probe)}`);
    this.name = 'AcliDownError';
    this.state = probe.state;
    this.detail = probe.detail;
    this.fix = jiraFix(probe.state);
  }
}
