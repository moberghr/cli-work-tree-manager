/**
 * What turns speech into text for the dictation box (components/Terminal/DictationBox.tsx), behind one interface so
 * another engine (a local Whisper, for the Windows and Linux apps) can come without the box changing. One engine for
 * now: the browser's own Web Speech API. work itself never touches the audio: the engine is the browser's, and work
 * neither records nor stores anything.
 */

/** Who hears the audio, said in the box. */
export type Recognizer = 'apple' | 'google' | 'microsoft' | 'device';

export interface AudioDestination {
  who: Recognizer;
  /** The audio may leave this computer (said once in the box, the first time: `DictationBox`). */
  leaves: boolean;
  /** The box's short line: where it is recognized. */
  label: string;
  /** Said once, the first time audio would leave the machine. */
  notice: string | null;
}

export const DESTINATIONS: Record<Recognizer, AudioDestination> = {
  apple: {
    who: 'apple',
    leaves: true,
    label: 'Apple recognizes it (on this Mac when macOS has the model)',
    notice:
      'Apple recognizes what you say: on this Mac when macOS has the dictation model for the language, otherwise on Apple’s servers. Dirigent records and stores nothing.',
  },
  google: {
    who: 'google',
    leaves: true,
    label: 'Audio goes to Google to be recognized',
    notice: 'Chrome sends your audio to Google to be recognized (it has no on-device model here). Dirigent records and stores nothing.',
  },
  microsoft: {
    who: 'microsoft',
    leaves: true,
    label: 'Audio goes to Microsoft to be recognized',
    notice: 'Edge sends your audio to Microsoft to be recognized. Dirigent records and stores nothing.',
  },
  device: { who: 'device', leaves: false, label: 'Recognized on this computer', notice: null },
};

/** Why an engine stopped. `fatal`: it can't recognize here (no permission, no service): the box falls back to typing. */
export interface DictationError {
  code: string;
  fatal: boolean;
  message: string;
}

export interface DictationCallbacks {
  /** The phrase being heard, as it stands (replaces the last one). */
  onInterim: (text: string) => void;
  /** A phrase it is sure of: added to the box. */
  onFinal: (text: string) => void;
  onError: (e: DictationError) => void;
  /** Listening for real (after any permission prompt). */
  onStart?: () => void;
  /** It stopped for good (not across its own end of speech, which it restarts). */
  onEnd?: () => void;
}

export interface DictationEngine {
  /** Can it run in this browser at all? (Whether it is allowed is known only once it starts: `onError`.) */
  available(): boolean;
  /** Where the audio goes for this language (Chrome asks whether its on-device model is there). */
  destination(lang: string): Promise<AudioDestination>;
  /** Listen until `stop`, in continuous mode: across the engine's own end of speech. */
  start(lang: string, cb: DictationCallbacks): void;
  stop(): void;
}

/** Errors that mean it can't recognize here: no permission, no service, no microphone, no such language. */
const FATAL = new Set(['not-allowed', 'service-not-allowed', 'network', 'audio-capture', 'language-not-supported', 'bad-grammar']);

/** In words, for the box. */
export function errorText(code: string): string {
  switch (code) {
    case 'not-allowed':
      return 'The microphone or speech recognition is not allowed for this page';
    case 'service-not-allowed':
      return 'Speech recognition is not available here';
    case 'network':
      return 'The speech service could not be reached';
    case 'audio-capture':
      return 'No microphone was found';
    case 'language-not-supported':
      return 'This language is not supported here';
    case 'restart-loop':
      return 'Speech recognition kept stopping';
    default:
      return `Speech recognition stopped (${code})`;
  }
}

/** Who recognizes it in this browser, from its user agent: Edge → Microsoft, Chrome → Google, else (Safari, the macOS app's WebKit) Apple. */
export function recognizerOf(userAgent: string): Exclude<Recognizer, 'device'> {
  if (/\bEdg(e|A|iOS)?\//.test(userAgent)) return 'microsoft';
  // Not `\b`: headless Chrome says "HeadlessChrome/".
  if (/(Chrome|Chromium|CriOS)\//.test(userAgent)) return 'google';
  return 'apple';
}

// The parts of the Web Speech API used here (lib.dom has no SpeechRecognition types).
interface SpeechAlternative {
  transcript: string;
}
interface SpeechResult {
  readonly isFinal: boolean;
  readonly length: number;
  [i: number]: SpeechAlternative;
}
interface SpeechResultEvent {
  resultIndex: number;
  results: { readonly length: number; [i: number]: SpeechResult };
}
export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  processLocally?: boolean;
  onstart: (() => void) | null;
  onresult: ((e: SpeechResultEvent) => void) | null;
  onerror: ((e: { error: string; message?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
export interface SpeechRecognitionCtor {
  new (): SpeechRecognitionLike;
  /** Chrome's on-device check (the current spec). */
  available?: (o: { langs: string[]; processLocally: boolean }) => Promise<string>;
}

/** The browser's SpeechRecognition, prefixed or not, or null. */
export function speechRecognitionOf(w: object): SpeechRecognitionCtor | null {
  const x = w as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
  return x.SpeechRecognition ?? x.webkitSpeechRecognition ?? null;
}

/** Restarts across its end of speech that come this fast, this many times in a row, are a loop: it stops. */
const LOOP_MS = 1000;
const LOOP_MAX = 5;

/** The Web Speech API engine (`SpeechRecognition` / `webkitSpeechRecognition`). */
export function webSpeechEngine(w: object = window, userAgent: string = navigator.userAgent): DictationEngine {
  const SR = speechRecognitionOf(w);
  let rec: SpeechRecognitionLike | null = null;
  let running = false;
  let local = false;
  return {
    available: () => SR !== null,
    async destination(lang) {
      const who = recognizerOf(userAgent);
      local = false;
      // Chrome with its on-device model installed: recognized on this computer (processLocally). Not installed: the
      // cloud, as before — the model is the browser's to download, not ours to start.
      if (SR?.available && who !== 'apple') {
        try {
          if ((await SR.available({ langs: [lang], processLocally: true })) === 'available') {
            local = true;
            return DESTINATIONS.device;
          }
        } catch {
          /* an older Chrome: no on-device check, so the cloud */
        }
      }
      return DESTINATIONS[who];
    },
    start(lang, cb) {
      if (!SR) {
        cb.onError({ code: 'service-not-allowed', fatal: true, message: errorText('service-not-allowed') });
        return;
      }
      running = true;
      let fatal = false;
      let quickEnds = 0;
      let startedAt = 0;
      const begin = () => {
        const r = new SR();
        rec = r;
        r.lang = lang;
        r.continuous = true;
        r.interimResults = true;
        r.maxAlternatives = 1;
        if (local) r.processLocally = true;
        r.onstart = () => cb.onStart?.();
        r.onresult = (e) => {
          if (rec !== r) return;
          let interim = '';
          for (let i = e.resultIndex; i < e.results.length; i++) {
            const res = e.results[i];
            const said = res[0]?.transcript ?? '';
            if (res.isFinal) cb.onFinal(said);
            else interim += said;
          }
          cb.onInterim(interim);
        };
        r.onerror = (e) => {
          if (rec !== r) return;
          // No speech for a while, or our own stop: not a reason to give up (the box has its own silence limit).
          if (e.error === 'no-speech' || e.error === 'aborted') return;
          fatal = FATAL.has(e.error);
          cb.onError({ code: e.error, fatal, message: errorText(e.error) });
          if (fatal) running = false;
        };
        r.onend = () => {
          if (rec !== r) return;
          cb.onInterim('');
          if (running && !fatal) {
            // Its own end of speech: listen again. Ending again at once, over and over, is a loop: stop.
            quickEnds = Date.now() - startedAt < LOOP_MS ? quickEnds + 1 : 0;
            if (quickEnds < LOOP_MAX) {
              startedAt = Date.now();
              try {
                r.start();
                return;
              } catch {
                /* a recognizer that won't start again: a new one below */
              }
              begin();
              return;
            }
            cb.onError({ code: 'restart-loop', fatal: false, message: errorText('restart-loop') });
          }
          running = false;
          rec = null;
          cb.onEnd?.();
        };
        startedAt = Date.now();
        r.start();
      };
      try {
        begin();
      } catch (err) {
        running = false;
        rec = null;
        cb.onError({ code: 'start-failed', fatal: true, message: `Speech recognition didn't start: ${(err as Error).message}` });
      }
    },
    stop() {
      running = false;
      const r = rec;
      rec = null;
      if (!r) return;
      try {
        r.abort();
      } catch {
        /* already stopped */
      }
    },
  };
}
