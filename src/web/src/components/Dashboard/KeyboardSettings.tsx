import { useEffect, useState } from 'react';
import type { SettingsWire } from '../../../../core/api-types.js';
import {
  canonicalBinding,
  chordOf,
  commandById,
  DEFAULT_KEYS_CONFIG,
  parseChord,
  resolveKeymap,
  shadowed,
  type KeyEventLike,
  type KeyLabels,
  type KeysConfig,
} from '../../../../core/settings/keymap.js';
import { keysForMac, labelOf, suspendKeys, takeKeysConfig } from '../../state/keyboard.js';
import {
  addBinding,
  isChanged,
  keyboardGroups,
  removeBinding,
  resetBindings,
  suggestedLeader,
  withLabels,
  withLeader,
} from '../../state/keyboard-settings.js';
import { Button, Select } from '../../ui/index.js';

/** What is being recorded: a command's next key, or the leader's. */
type Recording = { id: string; afterLeader: boolean } | null;

const LABEL_OPTIONS: Array<{ value: KeyLabels; label: string }> = [
  { value: 'auto', label: 'Auto (the browser’s layout, else US)' },
  { value: 'us', label: 'US' },
  { value: 'hr', label: 'Croatian' },
];

/**
 * Settings → Keyboard: every command (core/settings/keymap.ts) with its keys. Record takes the next key pressed (Esc
 * cancels; meanwhile no shortcut fires), × removes one, Reset goes back to the defaults; a key two commands share
 * says which one runs. The leader (off by default) and how keys are labelled are at the top. Saved to config.json's
 * `keys` as you change them.
 */
export function KeyboardSettings({
  keys,
  dropped,
  filter,
  save,
}: {
  keys: KeysConfig | undefined;
  dropped: string[] | undefined;
  filter: string;
  save: (keys: KeysConfig) => Promise<SettingsWire>;
}) {
  const cfg = keys ?? DEFAULT_KEYS_CONFIG;
  const mac = keysForMac();
  const [recording, setRecording] = useState<Recording>(null);
  const [error, setError] = useState<string | null>(null);
  const map = resolveKeymap(cfg, mac);
  const lost = shadowed(map);

  const apply = (next: KeysConfig) => {
    setError(null);
    save(next).then(
      (w) => takeKeysConfig(w.keys),
      (e: Error) => setError(e.message),
    );
  };

  // Recording: the next key is the recorder's, not a shortcut's (the dispatcher is paused).
  useEffect(() => {
    if (!recording) return;
    const resume = suspendKeys();
    const onKey = (e: KeyboardEvent) => {
      const chord = chordOf(e as KeyEventLike, mac);
      if (!chord) return; // a modifier on its own: wait for the key
      e.preventDefault();
      e.stopPropagation();
      if (chord === 'Escape') return setRecording(null);
      if (recording.id === 'leader') {
        const c = parseChord(chord)!;
        if (!c.ctrl && !c.mod && !c.alt) return setError('The leader needs Ctrl, ⌘ or Alt: a bare key is typed into the terminal.');
        setRecording(null);
        return apply(withLeader(cfg, chord));
      }
      if (!recording.afterLeader && map.leader && chord === map.leader) return setRecording({ ...recording, afterLeader: true });
      setRecording(null);
      apply(addBinding(cfg, recording.id, recording.afterLeader ? `Leader ${chord}` : chord, mac));
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      resume();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-armed per recording; cfg and map are this render's
  }, [recording]);

  const groups = keyboardGroups(filter);
  const f = filter.trim().toLowerCase();
  const showTop = !f || ['keyboard', 'shortcuts', 'leader', 'labels'].some((w) => w.startsWith(f) || f.startsWith(w));
  if (!groups.length && !showTop) return null;

  const winner = (id: string, text: string): string => {
    const c = map.conflicts.find((x) => x.binding === text && x.ids.includes(id));
    const first = c?.ids[0];
    return first === 'leader' ? 'the leader' : (commandById(first ?? '')?.title ?? 'another command');
  };
  const recordingLabel = recording?.afterLeader ? `${labelOf(map.leader!)} then…` : 'Press a key… (Esc cancels)';

  return (
    <section className="wd-settings-section wd-keyboard-settings" aria-label="Keyboard">
      <h2>Keyboard</h2>
      {showTop && (
        <>
          <div className="wd-setting">
            <span className="wd-setting-label">Leader</span>
            <div className="wd-setting-control">
              <label>
                <input
                  type="checkbox"
                  checked={!!cfg.leader}
                  onChange={(e) => apply(withLeader(cfg, e.target.checked ? suggestedLeader(mac) : null))}
                />{' '}
                {cfg.leader ? <kbd>{labelOf(canonicalBinding(cfg.leader, mac) ?? cfg.leader)}</kbd> : 'Off'}
              </label>
              {cfg.leader && (
                <Button variant="link" onClick={() => setRecording({ id: 'leader', afterLeader: false })}>
                  {recording?.id === 'leader' ? 'Press a key… (Esc cancels)' : 'Record'}
                </Button>
              )}
            </div>
            <p className="wd-setting-help">
              A key that waits for one more (Esc cancels): with it on, the leader then a letter runs a command (E archives, Z snoozes, G
              then I goes to the Inbox…). Pick one the terminal doesn&apos;t need.
            </p>
          </div>
          <div className="wd-setting">
            <label htmlFor="setting-keys-labels" className="wd-setting-label">
              Key labels
            </label>
            <div className="wd-setting-control">
              <Select id="setting-keys-labels" value={cfg.labels} onChange={(e) => apply(withLabels(cfg, e.target.value as KeyLabels))}>
                {LABEL_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </div>
            <p className="wd-setting-help">
              How keys are named where the browser can&apos;t say (the desktop app on Linux and macOS). A key is the same key on every
              layout: Alt+] is Alt+Đ on a Croatian keyboard.
            </p>
          </div>
        </>
      )}
      {dropped?.length ? (
        <p className="wd-setting-error" role="alert">
          Left out of config.json&apos;s keys: {dropped.join('; ')}.
        </p>
      ) : null}
      {groups.map(({ group, commands }) => (
        <div key={group} className="wd-keyboard-group">
          <h3>{group}</h3>
          <table className="wd-keyboard-table">
            <tbody>
              {commands.map((c) => {
                const bindings = map.bindings.get(c.id) ?? [];
                const rec = recording?.id === c.id;
                return (
                  <tr key={c.id} data-command={c.id} className={isChanged(cfg, c.id) ? 'wd-setting-set' : undefined}>
                    <td className="wd-keyboard-title">{c.title}</td>
                    <td className="wd-keyboard-keys">
                      {bindings.length === 0 && !rec && <span className="wd-web-muted">none</span>}
                      {bindings.map((b) => {
                        const off = lost.get(c.id)?.has(b.text);
                        const note = off ? `Doesn't fire: ${winner(c.id, b.text)} has it` : b.appOnly ? 'In the desktop app only' : '';
                        return (
                          <span key={b.text} className={'wd-keyboard-key' + (off ? ' wd-keyboard-key-off' : '')} title={note || undefined}>
                            <kbd>{labelOf(b.text)}</kbd>
                            {note && <span className="wd-web-muted"> {off ? `(${winner(c.id, b.text)} has it)` : '(app)'}</span>}
                            <Button
                              variant="link"
                              aria-label={`Remove ${labelOf(b.text)} from ${c.title}`}
                              onClick={() => apply(removeBinding(cfg, c.id, b.text, mac))}
                            >
                              ×
                            </Button>
                          </span>
                        );
                      })}
                      {rec && <span className="wd-keyboard-recording">{recordingLabel}</span>}
                    </td>
                    <td className="wd-keyboard-actions">
                      <Button variant="link" onClick={() => setRecording(rec ? null : { id: c.id, afterLeader: false })}>
                        {rec ? 'Cancel' : 'Record'}
                      </Button>
                      {isChanged(cfg, c.id) && (
                        <Button variant="link" onClick={() => apply(resetBindings(cfg, c.id))}>
                          Reset
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ))}
      {error && (
        <p className="wd-setting-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
