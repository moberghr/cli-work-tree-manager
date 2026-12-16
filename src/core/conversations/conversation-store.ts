import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { getConfigDir } from '../platform/config.js';
import { agentOf } from '../agents/index.js';
import { sessionIdFor } from '../sessions/session-id.js';
import { archiveRoot, readArchive, readArchivedTranscript } from '../archive/session-archive.js';
import { matchingLines, queryWords, snippet } from '../archive/archive-search.js';
import type { WorktreeSession } from '../sessions/session-types.js';
import type { ConversationHit } from '../api-types.js';
import type { ConversationPrLink } from '../agents/types.js';
import { noteSessionPrs, readSessionPrs } from '../pr/session-prs.js';
import { report } from '../platform/report.js';

/**
 * work's own copy of every session's Claude conversations, at
 * ~/.work/conversations/<session id>/<transcript>.jsonl. Claude Code
 * deletes its transcripts after a while (`cleanupPeriodDays`, 30 days by
 * default); this copy stays as long as the session, so a session's whole
 * history can be searched (`searchConversations`, GET
 * /api/conversations/search, `dirigent search`). Disk is cheap here; nothing of
 * it is held in memory.
 *
 * Synced incrementally: a transcript only ever grows, so only its new bytes
 * are appended (a source that got smaller was replaced: copied whole). Run
 * after each Claude turn (the status hook) and by a sweep at start and every
 * 30 minutes. Removing the session removes it (sessionStatePaths).
 */

const gunzip = promisify(zlib.gunzip);

export const conversationRoot = (): string => path.join(getConfigDir(), 'conversations');
export const conversationDirFor = (id: string, root = conversationRoot()): string => path.join(root, id);

export interface SyncResult {
  files: number;
  bytes: number;
  /** PRs its agent's new lines name as the session's (`AgentConversation.prLinks`), put on its list (session-prs.ts). */
  prs?: number;
}

/**
 * Bring a session's copy up to date with its transcripts. The new lines are read for the PRs they name as the
 * session's (`prLinks`) on the way, and those go on the session's PR list; a session whose list was never filled
 * from its whole conversation has its copy read once for them (`scanned`).
 */
export async function syncConversation(
  s: WorktreeSession,
  root = conversationRoot(),
  sources = agentOf(s).conversation?.files(s) ?? [],
  prLinks: ((text: string) => ConversationPrLink[]) | null | undefined = agentOf(s).conversation?.prLinks,
): Promise<SyncResult> {
  const id = sessionIdFor(s);
  const dir = conversationDirFor(id, root);
  const out: SyncResult = { files: 0, bytes: 0 };
  const found: ConversationPrLink[] = [];
  const scan = prLinks ? lineScanner((text) => found.push(...prLinks(text))) : null;
  for (const src of sources) {
    const dest = path.join(dir, path.basename(src.file));
    // Packed while it was quiet (compressQuietCopies): unchanged since, it
    // stays packed; the conversation went on, so unpack it and copy the rest.
    const packed = await packedState(dest, src.mtimeMs);
    if (packed === 'current') continue;
    if (packed === 'stale') await unpack(dest);
    let have = 0;
    let haveMtime = 0;
    try {
      const st = await fs.promises.stat(dest);
      [have, haveMtime] = [st.size, st.mtimeMs];
    } catch {
      /* not copied yet */
    }
    if (have === src.size) {
      // Complete; only its time may be off (a copy from before times were kept).
      if (Math.abs(haveMtime - src.mtimeMs) > 1000)
        await fs.promises.utimes(dest, new Date(), new Date(src.mtimeMs)).catch(() => undefined);
      continue;
    }
    await fs.promises.mkdir(dir, { recursive: true });
    if (have > src.size) {
      // Smaller than our copy: the file was replaced. Copy it whole (its lines are read by the scan below, or were).
      await fs.promises.copyFile(src.file, dest);
      out.bytes += src.size;
    } else {
      const feed = scan?.file();
      out.bytes += await appendRange(src.file, dest, have, src.size, feed);
      feed?.end();
    }
    // The copy's time is the conversation's last write, not when we copied
    // it: search orders by it, and shows it.
    await fs.promises.utimes(dest, new Date(), new Date(src.mtimeMs)).catch(() => undefined);
    out.files++;
  }
  if (prLinks) {
    const prs = await notePrLinks(s, id, dir, found, prLinks);
    if (prs) out.prs = prs;
  }
  return out;
}

/**
 * Feeds text in pieces to `onLines` as whole lines: a line cut at a piece's end waits for the rest. The first line of
 * a range that started mid-line is cut at its start — whatever reads it skips a line that doesn't parse.
 */
function lineScanner(onLines: (text: string) => void) {
  return {
    file() {
      let carry = '';
      return {
        push(buf: Buffer) {
          const text = carry + buf.toString('utf8');
          const nl = text.lastIndexOf('\n');
          if (nl < 0) {
            carry = text.length > 1_000_000 ? '' : text; // a line this long isn't one of the short lines read here
            return;
          }
          onLines(text.slice(0, nl));
          carry = text.slice(nl + 1);
        },
        end() {
          if (carry) onLines(carry);
          carry = '';
        },
      };
    },
  };
}

/** The new lines' PRs onto the session's list; the first time, every PR its whole kept copy names. Returns how many it named. */
async function notePrLinks(
  s: WorktreeSession,
  id: string,
  dir: string,
  found: ConversationPrLink[],
  prLinks: (text: string) => ConversationPrLink[],
): Promise<number> {
  if (s.archivedAt) return 0;
  const whole = rescanPrLinks.has(id) || !readSessionPrs(id)?.scanned;
  const links = [...found];
  // Scanned only when every file of the copy was read: one that couldn't be is read again next time.
  let readAll = true;
  if (whole) {
    // Read off the event loop, one file at a time (a long session's copy is tens of megabytes).
    const names = await fs.promises.readdir(dir).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') readAll = false;
      return [] as string[];
    });
    for (const n of names.filter((x) => x.endsWith('.jsonl') || x.endsWith('.jsonl.gz'))) {
      try {
        const buf = await fs.promises.readFile(path.join(dir, n));
        links.push(...prLinks((n.endsWith('.gz') ? await gunzip(buf) : buf).toString('utf8')));
      } catch (err) {
        // Vanished (packed meanwhile, or gone): its lines are in the other file or nowhere. Anything else: again.
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') readAll = false;
      }
    }
  }
  if (!links.length && !whole) return 0;
  try {
    notedPrLinks(id, links, whole && readAll);
  } catch (err) {
    // The new lines are copied already, so the next sync won't see them again: it reads the whole copy instead.
    rescanPrLinks.add(id);
    report('warn', `couldn't keep the PRs named in ${id}'s conversation (${(err as Error).message}); read again at the next sync`);
    return 0;
  }
  if (whole && readAll) rescanPrLinks.delete(id);
  return new Set(links.map((l) => l.url)).size;
}

/** Sessions whose PR links couldn't be kept: their whole copy is read again at the next sync (this process's memory). */
const rescanPrLinks = new Set<string>();

function notedPrLinks(id: string, links: ConversationPrLink[], scanned: boolean): void {
  noteSessionPrs(
    id,
    links.map((l) => ({
      url: l.url,
      number: l.number,
      ...(l.repo ? { repoId: l.repo.toLowerCase() } : {}),
      source: 'agent' as const,
      ...(l.at ? { at: l.at } : {}),
    })),
    new Date(),
    scanned ? { scanned: true } : {},
  );
}

/** A copy kept gzipped: its time is the conversation's last write, so a newer source means it went on. */
async function packedState(dest: string, srcMtimeMs: number): Promise<'none' | 'current' | 'stale'> {
  try {
    const st = await fs.promises.stat(`${dest}.gz`);
    return srcMtimeMs <= st.mtimeMs + 1000 ? 'current' : 'stale';
  } catch {
    return 'none';
  }
}

/** Back to a plain copy (the conversation went on): written beside it, then put in place. */
async function unpack(dest: string): Promise<void> {
  const gz = `${dest}.gz`;
  const tmp = `${dest}.unpack-${process.pid}`;
  await fs.promises.writeFile(tmp, zlib.gunzipSync(await fs.promises.readFile(gz)));
  await fs.promises.rename(tmp, dest);
  await fs.promises.rm(gz, { force: true });
}

/** How long a conversation stays untouched before its copy is gzipped. */
export const PACK_QUIET_MS = 2 * 24 * 3600_000;

/**
 * Gzip the copies of conversations nobody has written to for a while
 * (JSON lines shrink about tenfold). Lossless: search reads `.gz`, and a
 * sync unpacks one whose conversation goes on. Written beside it and
 * renamed, so a reader never sees half a file; its time stays the
 * conversation's last write.
 */
export async function compressQuietCopies(
  root = conversationRoot(),
  now = Date.now(),
  quietMs = PACK_QUIET_MS,
): Promise<{ files: number; bytesSaved: number }> {
  const out = { files: 0, bytesSaved: 0 };
  let dirs: string[];
  try {
    dirs = await fs.promises.readdir(root);
  } catch {
    return out;
  }
  for (const d of dirs) {
    const dir = path.join(root, d);
    let names: string[];
    try {
      names = (await fs.promises.readdir(dir)).filter((n) => n.endsWith('.jsonl'));
    } catch {
      continue;
    }
    for (const n of names) {
      const file = path.join(dir, n);
      try {
        const st = await fs.promises.stat(file);
        if (now - st.mtimeMs < quietMs) continue;
        const packed = zlib.gzipSync(await fs.promises.readFile(file));
        const tmp = `${file}.gz.tmp-${process.pid}`;
        await fs.promises.writeFile(tmp, packed);
        await fs.promises.utimes(tmp, new Date(), new Date(st.mtimeMs));
        await fs.promises.rename(tmp, `${file}.gz`);
        await fs.promises.rm(file, { force: true });
        out.files++;
        out.bytesSaved += st.size - packed.length;
      } catch {
        /* busy or gone: next sweep */
      }
    }
  }
  return out;
}

/**
 * Copy bytes [from, to) of `src` to the same offsets of `dest`; returns how
 * many. Written at the source's offsets, not appended: two syncs of one
 * session at once (a turn's and the sweep's, or `dirigent search` beside work
 * web) write the same bytes to the same place instead of doubling lines.
 */
async function appendRange(src: string, dest: string, from: number, to: number, feed?: { push(buf: Buffer): void }): Promise<number> {
  await (await fs.promises.open(dest, 'a')).close(); // create it if new
  const [inp, out] = [await fs.promises.open(src, 'r'), await fs.promises.open(dest, 'r+')];
  try {
    const chunk = 4 * 1024 * 1024;
    let done = 0;
    for (let pos = from; pos < to; pos += chunk) {
      const buf = Buffer.alloc(Math.min(chunk, to - pos));
      const { bytesRead } = await inp.read(buf, 0, buf.length, pos);
      if (bytesRead === 0) break;
      await out.write(buf, 0, bytesRead, pos);
      feed?.push(buf.subarray(0, bytesRead));
      done += bytesRead;
    }
    return done;
  } finally {
    await inp.close();
    await out.close();
  }
}

/** Sync many sessions, a few at a time. */
export async function syncConversations(
  sessions: WorktreeSession[],
  root = conversationRoot(),
  concurrency = 3,
): Promise<SyncResult & { sessions: number }> {
  const total = { files: 0, bytes: 0, sessions: 0 };
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, sessions.length) }, async () => {
      for (let i = next++; i < sessions.length; i = next++) {
        const r = await syncConversation(sessions[i], root).catch(() => ({ files: 0, bytes: 0 }));
        total.files += r.files;
        total.bytes += r.bytes;
        if (r.files) total.sessions++;
      }
    }),
  );
  return total;
}

const MAX_SESSIONS = 20;
const SNIPPETS_PER_SESSION = 3;

/** A session's transcript texts from its copy (plain or gzipped), newest first. */
function storedTranscripts(dir: string): Array<{ mtimeMs: number; read: () => string | null }> {
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl') || n.endsWith('.jsonl.gz'));
  } catch {
    return [];
  }
  return names
    .map((n) => {
      const file = path.join(dir, n);
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(file).mtimeMs;
      } catch {
        /* vanished */
      }
      const read = () => {
        try {
          const buf = fs.readFileSync(file);
          return (n.endsWith('.gz') ? zlib.gunzipSync(buf) : buf).toString('utf8');
        } catch {
          return null;
        }
      };
      return { mtimeMs, read };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/**
 * "What did we do about X?" across every session's kept conversation — live
 * and archived (an archive made before this store existed is read from its
 * archive copy). Every word must appear in one message (yours or Claude's)
 * or in an archive's written summary. Most recently active sessions first,
 * up to 20.
 */
export async function searchConversations(
  query: string,
  opts: { sessions: WorktreeSession[]; root?: string; archive?: string },
): Promise<ConversationHit[]> {
  const { words, jsonWords } = queryWords(query);
  if (words.length === 0) return [];
  const root = opts.root ?? conversationRoot();
  const archive = opts.archive ?? archiveRoot();
  const candidates = opts.sessions.map((s) => {
    const id = sessionIdFor(s);
    const stored = storedTranscripts(conversationDirFor(id, root));
    const rec = readArchive(id, archive);
    const lastMs = Math.max(0, ...stored.map((t) => t.mtimeMs), rec ? Date.parse(rec.archivedAt) || 0 : 0);
    // Its lines read as its agent writes them; none when work can't read that agent's conversations.
    const entries = agentOf(s).conversation?.entries ?? (() => []);
    return { s, id, stored, rec, lastMs, entries };
  });
  candidates.sort((a, b) => b.lastMs - a.lastMs);
  const hits: ConversationHit[] = [];
  for (const c of candidates) {
    if (hits.length >= MAX_SESSIONS) break;
    const snippets: ConversationHit['snippets'] = [];
    const written = c.rec?.summary.written;
    if (written && words.every((w) => written.toLowerCase().includes(w))) {
      snippets.push({ role: 'summary', text: snippet(written, words), at: c.rec!.archivedAt });
    }
    // An archived session reads its archive (complete as of archiving; from
    // before this store existed too), a live one its own copy. Each falls
    // back to the other when it has nothing readable (archive transcripts
    // dropped by config, no sync yet).
    const fromArchive = (c.rec?.transcripts ?? []).map((t) => () => readArchivedTranscript(c.id, t.file, archive));
    const fromStore = c.stored.map((t) => t.read);
    const [first, second] = c.s.archivedAt ? [fromArchive, fromStore] : [fromStore, fromArchive];
    for (const texts of [first, second]) {
      let readAny = false;
      for (const read of texts) {
        if (snippets.length >= SNIPPETS_PER_SESSION) break;
        const raw = read();
        if (raw === null) continue;
        readAny = true;
        await new Promise((r) => setImmediate(r)); // a big history doesn't hold up the server
        snippets.push(...matchingLines(raw, words, jsonWords, SNIPPETS_PER_SESSION - snippets.length, c.entries));
      }
      if (readAny) break;
    }
    if (!snippets.length) continue;
    hits.push({
      sessionId: c.id,
      target: c.s.target,
      branch: c.s.branch,
      archived: !!c.s.archivedAt,
      archivedAt: c.s.archivedAt ?? null,
      worktreeRemoved: !!c.rec?.worktreeRemoved && !!c.s.archivedAt,
      lastAt: c.lastMs ? new Date(c.lastMs).toISOString() : null,
      snippets,
    });
  }
  return hits;
}
