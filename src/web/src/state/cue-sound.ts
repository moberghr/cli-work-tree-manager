import type { NotifyEvent } from '../api/client.js';

/**
 * The cue: an optional sound when a session starts waiting for you (attention-inbox.md, "The cue's sound"). Two soft
 * notes rising a fourth, A4 then D5 — a conductor's tap, not an alarm — and, for a finished turn, one lower note.
 * Synthesised with the Web Audio API: no file, no dependency. Off unless turned on, per browser (localStorage). It
 * plays when this tab is sent a `notify` that it would show (`notifyWanted`, use-presence.ts): the server's presence
 * routing decides, never a second rule here. The notes are pure; the AudioContext is made on first use and resumed
 * by the click that turns the sound on (browsers let a page play only after a gesture). Audio that is blocked plays
 * nothing and throws nothing.
 */

/** What the cue says: a session waits on your input, or finished a turn. */
export type CueKind = 'needs' | 'done';

/** One note: when it starts (seconds after the first), its pitch, its loudest gain, how fast it rises and fades. */
export interface CueNote {
  at: number;
  freq: number;
  type: 'sine' | 'triangle';
  peak: number;
  attack: number;
  decay: number;
}

const A4 = 440;
const D5 = 587.33;
const D4 = 293.66;

/** The notes of a cue. Pure. */
export function cueNotes(kind: CueKind): CueNote[] {
  if (kind === 'done') return [{ at: 0, freq: D4, type: 'sine', peak: 0.09, attack: 0.012, decay: 0.28 }];
  return [
    { at: 0, freq: A4, type: 'triangle', peak: 0.1, attack: 0.012, decay: 0.25 },
    { at: 0.14, freq: D5, type: 'triangle', peak: 0.1, attack: 0.012, decay: 0.25 },
  ];
}

/** How long a cue sounds, its last note's end (seconds). Pure. */
export function cueLength(notes: readonly CueNote[]): number {
  return Math.max(0, ...notes.map((n) => n.at + n.attack + n.decay));
}

/** Which cue a server `notify` sounds, if any: input needed, or a finished turn. Pure. */
export function cueKindOf(kind: NotifyEvent['kind']): CueKind | null {
  return kind === 'needs_input' ? 'needs' : kind === 'idle' ? 'done' : null;
}

// ---- The switch (per browser) ----------------------------------------------------------------------------------

const CUE_KEY = 'work-web:cue-sound';
/** Said on this window when the switch changes, so every switch on the page shows it (other tabs: `storage`). */
export const CUE_CHANGED = 'work-web:cue-sound';

/** Whether the cue is on in this browser: off unless turned on. */
export function readCueOn(): boolean {
  try {
    return localStorage.getItem(CUE_KEY) === 'on';
  } catch {
    return false;
  }
}

export function writeCueOn(on: boolean): void {
  try {
    if (on) localStorage.setItem(CUE_KEY, 'on');
    else localStorage.removeItem(CUE_KEY);
  } catch {
    /* this time only */
  }
  window.dispatchEvent(new Event(CUE_CHANGED));
}

// ---- Playing ---------------------------------------------------------------------------------------------------

/** The part of an AudioContext the cue uses (a test's fake has only this). */
export interface CueAudio {
  readonly state: string;
  readonly currentTime: number;
  readonly destination: AudioNode;
  resume(): Promise<void>;
  createOscillator(): OscillatorNode;
  createGain(): GainNode;
}

/** How long a suspended context may take to start before the cue is dropped: a late one would sound out of place. */
const RESUME_WAIT_MS = 300;

/** The browser's AudioContext, or null where there is none or it may not be made. */
function browserAudio(): CueAudio | null {
  try {
    const w = window as unknown as { AudioContext?: new () => CueAudio; webkitAudioContext?: new () => CueAudio };
    const Make = w.AudioContext ?? w.webkitAudioContext;
    return Make ? new Make() : null;
  } catch {
    return null;
  }
}

function schedule(audio: CueAudio, notes: readonly CueNote[]): void {
  const t0 = audio.currentTime + 0.02;
  for (const n of notes) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    const start = t0 + n.at;
    const end = start + n.attack + n.decay;
    osc.type = n.type;
    osc.frequency.setValueAtTime(n.freq, start);
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(n.peak, start + n.attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, end);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start(start);
    osc.stop(end + 0.02);
  }
}

/**
 * A player over one AudioContext, made on first use (`make`). `play` sounds a cue now; a context the browser holds
 * suspended (no gesture on this page yet) is asked to start, and the cue is dropped unless it does at once — so it
 * never sounds later, at the next click. Never throws.
 */
export function createCuePlayer(make: () => CueAudio | null = browserAudio) {
  let audio: CueAudio | null = null;
  const get = (): CueAudio | null => (audio ??= make());
  return {
    play(kind: CueKind): void {
      try {
        const a = get();
        if (!a) return;
        const notes = cueNotes(kind);
        if (a.state === 'running') {
          schedule(a, notes);
          return;
        }
        let late = false;
        const timer = setTimeout(() => (late = true), RESUME_WAIT_MS);
        a.resume().then(
          () => {
            clearTimeout(timer);
            try {
              if (!late && a.state === 'running') schedule(a, notes);
            } catch {
              /* blocked: silent */
            }
          },
          () => clearTimeout(timer),
        );
      } catch {
        /* no audio here: silent */
      }
    },
  };
}

const player = createCuePlayer();

/** Sound a cue now (the switch's click: it is the gesture that lets the page play). */
export function playCue(kind: CueKind): void {
  player.play(kind);
}

// ---- One sound per event ---------------------------------------------------------------------------------------

const LAST_KEY = 'work-web:cue-last';
/** The same session's same news within this is the same event, sent to another tab. */
const SAME_EVENT_MS = 2000;

/**
 * Whether this tab is the one to sound an event every open tab was sent (`notify` goes to each): the first to claim
 * it, under a lock shared by the browser's tabs where there are Web Locks. Storage that fails: this tab plays.
 */
export async function claimCue(event: string, now: () => number = Date.now): Promise<boolean> {
  const claim = (): boolean => {
    try {
      const t = now();
      // The events sounded in the last SAME_EVENT_MS, by any tab: { event: when }.
      let recent: Record<string, number> = {};
      try {
        const stored: unknown = JSON.parse(localStorage.getItem(LAST_KEY) ?? '{}');
        if (stored && typeof stored === 'object' && !Array.isArray(stored)) recent = stored as Record<string, number>;
      } catch {
        /* unreadable: start afresh */
      }
      const at = recent[event];
      if (typeof at === 'number' && t - at < SAME_EVENT_MS) return false;
      const kept: Record<string, number> = { [event]: t };
      for (const [k, v] of Object.entries(recent)) if (typeof v === 'number' && t - v < SAME_EVENT_MS && k !== event) kept[k] = v;
      localStorage.setItem(LAST_KEY, JSON.stringify(kept));
      return true;
    } catch {
      return true;
    }
  };
  const locks = (navigator as Navigator & { locks?: { request: <T>(name: string, fn: () => T) => Promise<T> } }).locks;
  if (!locks?.request) return claim();
  try {
    return await locks.request('work-web:cue', claim);
  } catch {
    return claim();
  }
}

/**
 * A `notify` this tab would show (`notifyWanted`): its cue, when the switch is on and it has one, once however many
 * tabs got it.
 */
export function cueForNotify(ev: Pick<NotifyEvent, 'sessionId' | 'kind'>, play: (kind: CueKind) => void = playCue): void {
  const kind = cueKindOf(ev.kind);
  if (!kind || !readCueOn()) return;
  void claimCue(`${ev.sessionId}:${ev.kind}`).then((mine) => {
    if (mine) play(kind);
  });
}
