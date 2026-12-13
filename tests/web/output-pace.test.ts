import { describe, expect, it } from 'vitest';
import { HIDDEN_PACE_MS, OutputPace, PACE_MAX_BYTES, asksForAnswer } from '../../src/web/src/state/output-pace.js';
import { ACK_EVERY, HIGH_WATERMARK } from '../../src/core/pty/flow-control.js';
import { MAX_FRAME_CHARS } from '../../src/core/pty/output-pacer.js';

const bytes = (s: string) => new TextEncoder().encode(s);
const text = (u: Uint8Array | null) => (u === null ? null : new TextDecoder().decode(u));

describe('OutputPace', () => {
  it('writes a shown terminal’s output as it comes', () => {
    const p = new OutputPace();
    expect(text(p.push(bytes('a'), true, 0))).toBe('a');
    expect(text(p.push(bytes('b'), true, 1))).toBe('b');
    expect(p.dueIn(2)).toBeNull();
  });

  it('holds a hidden terminal’s output and gives it as one write when it is due', () => {
    const p = new OutputPace();
    expect(p.push(bytes('one '), false, 0)).toBeNull();
    expect(p.push(bytes('two '), false, 400)).toBeNull();
    expect(p.dueIn(400)).toBe(HIDDEN_PACE_MS - 400);
    expect(text(p.flush())).toBe('one two ');
    expect(p.flush()).toBeNull();
    expect(p.dueIn(500)).toBeNull();
  });

  it('gives what is held with the chunk that arrives once the pace is up, the timer or not', () => {
    const p = new OutputPace();
    expect(p.push(bytes('a'), false, 0)).toBeNull();
    expect(text(p.push(bytes('b'), false, HIDDEN_PACE_MS))).toBe('ab');
  });

  it('writes what it held first when the terminal is shown again', () => {
    const p = new OutputPace();
    expect(p.push(bytes('held '), false, 0)).toBeNull();
    expect(text(p.push(bytes('now'), true, 10))).toBe('held now');
  });

  it('holds less than the cap, and writes once the cap is reached', () => {
    const p = new OutputPace();
    expect(p.push(new Uint8Array(PACE_MAX_BYTES - 1).fill(0x78), false, 0)).toBeNull();
    expect(p.push(bytes('x'), false, 1)?.length).toBe(PACE_MAX_BYTES);
  });

  it('holds so little that the host never counts a hidden terminal as behind for holding', () => {
    // What is held, the frame the host sends next and what the ack counter has not sent yet are all unacked.
    expect(PACE_MAX_BYTES + MAX_FRAME_CHARS + ACK_EVERY).toBeLessThanOrEqual(HIGH_WATERMARK);
  });

  it('writes at once output that asks the terminal something, with what was held before it', () => {
    const p = new OutputPace();
    expect(p.push(bytes('drawing'), false, 0)).toBeNull();
    expect(text(p.push(bytes('\x1b[6n'), false, 5))).toBe('drawing\x1b[6n');
  });

  it('catches a query split across two chunks', () => {
    const p = new OutputPace();
    expect(p.push(bytes('text\x1b[?'), false, 0)).toBeNull();
    expect(text(p.push(bytes('u'), false, 5))).toBe('text\x1b[?u');
  });

  it('catches a split query whose first half was already written by the timer', () => {
    const p = new OutputPace();
    expect(p.push(bytes('\x1b]11;'), false, 0)).toBeNull();
    expect(text(p.flush())).toBe('\x1b]11;');
    expect(text(p.push(bytes('?\x07'), false, 5))).toBe('?\x07');
  });
});

describe('asksForAnswer', () => {
  const asks = (s: string) => asksForAnswer(bytes(s)).asks;

  it('is no for what a busy agent redraws with', () => {
    const frame =
      '\x1b[?2026h\x1b[20A\r\x1b[2K\x1b[38;5;208m⠋\x1b[0m Thinking…\x1b[1;1H\x1b[J\x1b[?25l\x1b[?25h\x1b[4 q\x1b[>1u\x1b[<u\x1b[!p\x1b[?2026l';
    expect(asks(frame)).toBe(false);
    expect(asks('\x1b]8;;https://example.com/a?b=1\x1b\\link\x1b]8;;\x1b\\')).toBe(false);
    expect(asks('\x1b]0;a title\x07')).toBe(false);
  });

  it('is yes for each kind of query', () => {
    for (const q of [
      '\x1b[c',
      '\x1b[>c',
      '\x1b[5n',
      '\x1b[6n',
      '\x1b[?6n',
      '\x1b[?2026$p',
      '\x1b[>q',
      '\x1b[?u',
      '\x1b[18t',
      '\x1b]11;?\x07',
      '\x1b]4;1;?\x1b\\',
      '\x1bP+q544e\x1b\\',
    ])
      expect(asks(`before ${q} after`), JSON.stringify(q)).toBe(true);
  });

  it('carries an unfinished sequence, and nothing once it is finished', () => {
    expect(text(asksForAnswer(bytes('a\x1b')).carry)).toBe('\x1b');
    expect(text(asksForAnswer(bytes('a\x1b[38;5')).carry)).toBe('\x1b[38;5');
    expect(text(asksForAnswer(bytes('a\x1b]0;tit')).carry)).toBe('\x1b]0;tit');
    expect(asksForAnswer(bytes('a\x1b[0m')).carry.length).toBe(0);
  });

  it('is yes for a query right after a sequence an ESC cut short, and for the C1 forms', () => {
    expect(asks('\x1b[\x1b[6n')).toBe(true);
    expect(asks('\x1b\x1b[6n')).toBe(true);
    expect(asks('\u009b6n')).toBe(true);
    expect(asks('\u009bc')).toBe(true);
  });

  it('carries an unfinished sequence only up to a length', () => {
    const osc = (n: number) => bytes('\x1b]52;c;' + 'A'.repeat(n - 7));
    expect(asksForAnswer(osc(4096)).carry.length).toBe(4096);
    expect(asksForAnswer(osc(4097)).carry.length).toBe(0);
  });

  it('still says yes when a later sequence in the same chunk is unfinished', () => {
    const read = asksForAnswer(bytes('\x1b[6n\x1b[3'));
    expect(read.asks).toBe(true);
    expect(text(read.carry)).toBe('\x1b[3');
  });
});
