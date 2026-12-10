import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button, TextArea } from '../../ui/index.js';
import { VOICE_COMMANDS, applyPhrase, dictationShortcutText, interimTail, osDictationHint } from '../../state/dictation.js';
import { DESTINATIONS, type AudioDestination, type DictationEngine } from '../../state/dictation-engine.js';

/** No words for this long: it stops listening (the box stays; the mic button or the shortcut listens again). */
export const SILENCE_MS = 60_000;

/** English only for now (the user's choice); the engine interface takes any language. */
export const DICTATION_LANG = 'en-US';

const toldKey = (who: string) => `work.dictation.told.${who}`;

/** Has this browser been told, once, that audio goes to this recognizer? Remembered per browser. */
function told(who: string): boolean {
  try {
    return localStorage.getItem(toldKey(who)) === '1';
  } catch {
    return false;
  }
}
function markTold(who: string): void {
  try {
    localStorage.setItem(toldKey(who), '1');
  } catch {
    /* storage blocked: said again next time */
  }
}

interface Props {
  engine: DictationEngine;
  platform: 'mac' | 'windows' | 'other';
  /**
   * Type the text into the terminal; `submit` presses Enter after it; `spoken`: speech went into it (a final phrase or
   * the one still being heard — typed alone, false), for the terminal to tell its agent (dictation.ts `DICTATED_MARKER`).
   * Returns why it couldn't (the session has exited), or null once typed: the box then stays open with its text and
   * says why.
   */
  onType: (text: string, submit: boolean, spoken: boolean) => string | null;
  /** The box is done (sent, inserted or discarded). */
  onClose: () => void;
  /** Bumped when the shortcut is pressed while the box is open: the mic on or off. */
  toggle?: number;
  /** The text it opens with (a box kept while another session was shown: `dictation-drafts.ts`). */
  initialText?: string;
  /** Speech went into `initialText` (a kept box's). */
  initialSpoken?: boolean;
  /** Listen as it opens (a new box); false for a kept one, which comes back with the mic off. */
  listenAtOnce?: boolean;
  /** Its text, as it changes, and whether speech went into it: kept for when this session is shown again. */
  onDraft?: (text: string, spoken: boolean) => void;
}

type Mode = 'starting' | 'listening' | 'off' | 'unavailable';

/**
 * The dictation box over the bottom of a terminal: a text box that fills as you speak (the phrase being heard greyed
 * under it), and stays a plain text box you can fix by hand — or dictate into with the system's own dictation where
 * no engine recognizes speech. Enter sends it to the terminal and presses Enter; ⇧Enter a new line; Alt+Enter (Insert)
 * types it without Enter; Esc discards. Nothing is ever sent on its own. See session-navigation.md, "Dictation".
 */
export function DictationBox({
  engine,
  platform,
  onType,
  onClose,
  toggle = 0,
  initialText = '',
  initialSpoken = false,
  listenAtOnce = true,
  onDraft,
}: Props) {
  const [text, setText] = useState(initialText);
  const textRef = useRef(text);
  textRef.current = text;
  // Speech went into this box's text (a final phrase, or the phrase being heard kept or sent): its agent is told so.
  const [spoken, setSpoken] = useState(initialSpoken);
  const spokenRef = useRef(spoken);
  spokenRef.current = spoken;
  const markSpoken = useCallback(() => {
    spokenRef.current = true;
    setSpoken(true);
  }, []);
  const [interim, setInterim] = useState('');
  const interimRef = useRef(interim);
  interimRef.current = interim;
  const [mode, setMode] = useState<Mode>(() => (!engine.available() ? 'unavailable' : listenAtOnce ? 'starting' : 'off'));
  const [problem, setProblem] = useState<string | null>(null);
  const [where, setWhere] = useState<AudioDestination | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const silence = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The callbacks of a listening that was stopped meanwhile do nothing: each start has its own number.
  const run = useRef(0);
  const done = useRef(false);
  // It has listened in this box: a fatal error after that (the network gone) is a problem, not "can't recognize here".
  const heard = useRef(false);

  const mac = platform === 'mac';

  const stopListening = useCallback(
    (why: string | null) => {
      run.current++;
      engine.stop();
      if (silence.current) clearTimeout(silence.current);
      interimRef.current = '';
      setInterim('');
      setMode((m) => (m === 'unavailable' ? m : 'off'));
      setProblem(why);
    },
    [engine],
  );
  const finish = useCallback(
    (how: 'send' | 'insert' | 'discard') => {
      if (done.current) return;
      // What you see is what goes: the phrase still being heard too.
      const tail = interimTail(textRef.current, interimRef.current);
      const all = textRef.current + tail;
      if (tail) markSpoken();
      // § Send with nothing to send does nothing: an Enter alone, said by voice, would take a permission prompt's
      // default answer.
      if (how === 'send' && !all.trim()) return;
      if (how !== 'discard') {
        const why = onType(all, how === 'send', spokenRef.current);
        if (why) {
          // Not typed: the box stays, with all of it (the phrase being heard too), the mic off, and why.
          textRef.current = all;
          setText(all);
          stopListening(why);
          return;
        }
      }
      done.current = true;
      run.current++;
      engine.stop();
      onClose();
    },
    [engine, onType, onClose, stopListening, markSpoken],
  );
  const finishRef = useRef(finish);
  finishRef.current = finish;

  const quiet = useCallback(() => {
    if (silence.current) clearTimeout(silence.current);
    silence.current = setTimeout(() => stopListening('Stopped listening after a minute of silence.'), SILENCE_MS);
  }, [stopListening]);

  const listen = useCallback(async () => {
    if (!engine.available()) return;
    const mine = ++run.current;
    setProblem(null);
    setMode('starting');
    let dest: AudioDestination;
    try {
      dest = await engine.destination(DICTATION_LANG);
    } catch {
      dest = DESTINATIONS.apple;
    }
    if (run.current !== mine) return;
    setWhere(dest);
    if (dest.leaves && dest.notice && !told(dest.who)) {
      setNotice(dest.notice);
      markTold(dest.who);
    }
    quiet();
    engine.start(DICTATION_LANG, {
      onStart: () => {
        if (run.current !== mine) return;
        heard.current = true;
        setMode('listening');
      },
      onInterim: (t) => {
        if (run.current !== mine) return;
        interimRef.current = t;
        if (t) heard.current = true;
        setInterim(t);
        if (t) quiet();
      },
      onFinal: (phrase) => {
        if (run.current !== mine) return;
        quiet();
        heard.current = true;
        const { text: next, command } = applyPhrase(textRef.current, phrase);
        // Words said (not "new line" alone, nor a bare "send it").
        if (next.trim() !== textRef.current.trim()) markSpoken();
        textRef.current = next;
        setText(next);
        // The phrase being heard is this one, now final: cleared before a "send it" below reads it (finish adds it).
        interimRef.current = '';
        setInterim('');
        // WebKit says nothing when it starts; a phrase means it listens.
        setMode('listening');
        if (command === 'send') finishRef.current('send');
        else if (command === 'cancel') finishRef.current('discard');
      },
      onError: (e) => {
        if (run.current !== mine) return;
        if (e.fatal && heard.current) {
          // It worked here, then stopped (the network or the microphone gone): the mic off, the problem said, and
          // the mic button or the shortcut tries again.
          stopListening(e.message);
        } else if (e.fatal) {
          // Its first start failed: it can't recognize here. A plain text box, with the system's own dictation.
          run.current++;
          if (silence.current) clearTimeout(silence.current);
          setInterim('');
          setMode('unavailable');
          setProblem(e.message);
        } else setProblem(e.message);
      },
      onEnd: () => {
        if (run.current !== mine) return;
        if (silence.current) clearTimeout(silence.current);
        setInterim('');
        setMode((m) => (m === 'unavailable' ? m : 'off'));
      },
    });
  }, [engine, quiet, stopListening, markSpoken]);

  // Opened: listen at once. Closed: stop.
  useEffect(() => {
    if (engine.available() && listenAtOnce) void listen();
    // The refs themselves (not a value read from them): the cleanup ends whatever listening runs by then.
    const runs = run;
    const timer = silence;
    return () => {
      runs.current++;
      engine.stop();
      if (timer.current) clearTimeout(timer.current);
    };
    // Once per box: a new engine is a new box (PtyView keys it).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Its text kept as it changes (for when this session is shown again).
  const draft = useRef(onDraft);
  draft.current = onDraft;
  useEffect(() => draft.current?.(text, spoken), [text, spoken]);

  // The tab hidden: the microphone goes off.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') stopListening(null);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [stopListening]);

  const micOn = mode === 'listening' || mode === 'starting';
  const toggleMic = useCallback(() => {
    if (mode === 'unavailable') return;
    if (micOn) stopListening(null);
    else void listen();
    area.current?.focus();
  }, [mode, micOn, stopListening, listen]);

  // § Editing stops the mic: you fixing a word while it listens would get the next phrase added at the end under your
  // hands. What was still being heard is kept as text (nothing you said vanishes); Listen or the shortcut goes on,
  // adding at the end.
  const stopForEditing = (value: string) => {
    if (!micOn) return value;
    const tail = interimTail(value, interimRef.current);
    if (tail) markSpoken();
    const kept = value + tail;
    textRef.current = kept;
    stopListening(null);
    return kept;
  };
  const onEdit = (value: string) => setText(stopForEditing(value));
  // A click in the text (to put the caret somewhere) while it listens: the same.
  const onPointerDown = () => {
    if (micOn) setText(stopForEditing(textRef.current));
  };

  // The shortcut again, while open: the mic on or off.
  const lastToggle = useRef(toggle);
  useEffect(() => {
    if (toggle === lastToggle.current) return;
    lastToggle.current = toggle;
    toggleMic();
  }, [toggle, toggleMic]);

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish('discard');
    } else if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      finish(e.altKey ? 'insert' : 'send');
    }
  };

  const hint = mode === 'unavailable' ? osDictationHint(platform) : null;
  const status = mode === 'unavailable' ? null : mode === 'listening' ? 'Listening…' : mode === 'starting' ? 'Starting…' : 'Mic off';
  return (
    <div className="wd-dictation" role="group" aria-label="Dictation">
      {notice && (
        <p className="wd-dictation-notice" role="note">
          {notice}
        </p>
      )}
      <TextArea
        ref={area}
        className="wd-dictation-text"
        rows={3}
        autoFocus
        value={text}
        placeholder={mode === 'unavailable' ? 'Type here, or dictate with your system’s dictation…' : 'Speak — or type…'}
        aria-label="Text to type into the terminal"
        onChange={(e) => onEdit(e.target.value)}
        onMouseDown={onPointerDown}
        onKeyDown={onKeyDown}
      />
      {interim && (
        <p className="wd-dictation-interim" aria-live="polite">
          {interim}
        </p>
      )}
      {(problem || hint) && (
        <p className="wd-dictation-problem" role="status">
          {[problem, hint ?? (mode === 'unavailable' ? 'Type what you want to send.' : null)].filter(Boolean).join(' ')}
        </p>
      )}
      <div className="wd-dictation-bar">
        {status && (
          <>
            {/* What it does, not what it is: Stop listening while it listens, Listen when it doesn't. */}
            <Button
              variant="quiet"
              className="wd-dictation-mic"
              aria-pressed={micOn}
              title={`${micOn ? 'Stop listening' : 'Listen'} (${dictationShortcutText(mac)})`}
              onClick={toggleMic}
            >
              {micOn ? '■ Stop listening' : '● Listen'}
            </Button>
            <span className="wd-dictation-status" role="status">
              {micOn && (
                <span className="wd-dictation-dot wd-dictation-dot-on" aria-hidden="true">
                  ●{' '}
                </span>
              )}
              {status}
            </span>
          </>
        )}
        {where && mode !== 'unavailable' && <span className="wd-dictation-where">{where.label}</span>}
        <span className="wd-dictation-keys">
          Enter sends · ⇧Enter new line · {mac ? '⌥' : 'Alt+'}Enter inserts · Esc discards
          {mode !== 'unavailable' && <> · typing stops the mic · say {VOICE_COMMANDS.map((c) => `“${c.phrase}”`).join(', ')} at the end</>}
        </span>
        <Button
          size="sm"
          className="wd-dictation-insert"
          title="Type it into the terminal without pressing Enter"
          onClick={() => finish('insert')}
        >
          Insert
        </Button>
        <Button
          variant="primary"
          size="sm"
          className="wd-dictation-send"
          title="Type it into the terminal and press Enter"
          onClick={() => finish('send')}
        >
          Send
        </Button>
      </div>
    </div>
  );
}
