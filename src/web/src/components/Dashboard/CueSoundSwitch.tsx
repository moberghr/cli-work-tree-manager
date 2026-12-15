import { useCallback, useEffect, useState } from 'react';
import { CUE_CHANGED, playCue, readCueOn, writeCueOn } from '../../state/cue-sound.js';

/**
 * The cue's switch, kept in step everywhere it is shown (the Inbox's header, the version menu) and with the browser's
 * other tabs. Turning it on plays the cue once: you hear what you chose, and the click is the gesture that lets the
 * page play sound later.
 */
export function useCueSound(): { on: boolean; set: (on: boolean) => void } {
  const [on, setOn] = useState(readCueOn);
  useEffect(() => {
    const sync = () => setOn(readCueOn());
    window.addEventListener(CUE_CHANGED, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(CUE_CHANGED, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  const set = useCallback((next: boolean) => {
    writeCueOn(next);
    setOn(next);
    if (next) playCue('needs');
  }, []);
  return { on, set };
}

/** "Play a sound when a session needs you": a checkbox (a browser's own, as every one in the app). */
export function CueSoundSwitch({ className }: { className: string }) {
  const { on, set } = useCueSound();
  return (
    <label
      className={className}
      title="In this browser: a soft two-note cue when a session starts waiting on your input (a lower one when it finishes a turn), only when you aren’t looking at it"
    >
      <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />
      <span>Play a sound when a session needs you</span>
    </label>
  );
}
