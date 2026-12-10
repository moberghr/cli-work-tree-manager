// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DictationBox } from '../../src/web/src/components/Terminal/DictationBox.js';
import { webSpeechEngine } from '../../src/web/src/state/dictation-engine.js';
import { FakeRecognition } from './dictation-fake.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MAC_APP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';

let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  localStorage.clear();
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  FakeRecognition.reset();
});

const q = <T extends Element>(sel: string) => container.querySelector<T>(sel);
const area = () => q<HTMLTextAreaElement>('.wd-dictation-text')!;
/** Let the engine's destination (a promise) settle and the box start listening. */
const settle = () => act(async () => new Promise((r) => setTimeout(r, 0)));

async function open(
  platform: 'mac' | 'windows' | 'other' = 'mac',
  w: object = { webkitSpeechRecognition: FakeRecognition },
  more: {
    initialText?: string;
    initialSpoken?: boolean;
    listenAtOnce?: boolean;
    onDraft?: (t: string, spoken: boolean) => void;
    toggle?: number;
  } = {},
  onType = vi.fn((_text: string, _submit: boolean, _spoken: boolean): string | null => null),
) {
  const onClose = vi.fn();
  const engine = webSpeechEngine(w, MAC_APP);
  const render = (extra: { toggle?: number } = {}) =>
    act(() => root.render(createElement(DictationBox, { engine, platform, onType, onClose, ...more, ...extra })));
  render();
  await settle();
  return { onType, onClose, render };
}

function press(key: string, opts: KeyboardEventInit = {}) {
  act(() => {
    area().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts }));
  });
}

describe('DictationBox', () => {
  it('opens listening at once; words appear live (the phrase being heard greyed), then in the box; Enter sends and closes', async () => {
    const { onType, onClose } = await open();
    const rec = FakeRecognition.last;
    expect(rec.starts).toBe(1);
    expect(document.activeElement).toBe(area());
    act(() => rec.onstart?.());
    expect(q('.wd-dictation-status')!.textContent).toContain('Listening');
    act(() => rec.hear('run the', false));
    expect(q('.wd-dictation-interim')!.textContent).toBe('run the');
    expect(area().value).toBe('');
    act(() => rec.hear('run the tests', true));
    expect(area().value).toBe('run the tests');
    expect(q('.wd-dictation-interim')).toBeNull();
    press('Enter');
    expect(onType).toHaveBeenCalledWith('run the tests', true, true);
    expect(onClose).toHaveBeenCalled();
    expect(rec.aborted).toBe(true);
  });

  it('says once where the audio goes (Apple, in the macOS app), remembered per browser', async () => {
    await open();
    expect(q('.wd-dictation-notice')!.textContent).toMatch(/Apple/);
    expect(q('.wd-dictation-where')!.textContent).toMatch(/Apple recognizes it/);
    act(() => root.unmount());
    root = createRoot(container);
    await open();
    expect(q('.wd-dictation-notice')).toBeNull();
    expect(q('.wd-dictation-where')!.textContent).toMatch(/Apple/);
  });

  it('the box is a text box: what you fix by hand stays (the mic goes off), the next phrase goes after it; Insert types without Enter', async () => {
    const { onType } = await open();
    const rec = FakeRecognition.last;
    act(() => rec.hear('fix the bild', true));
    // React's onChange, as typing does.
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      set.call(area(), 'fix the build');
      area().dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => q<HTMLButtonElement>('.wd-dictation-mic')!.click());
    await settle();
    act(() => FakeRecognition.last.hear('please', true));
    expect(area().value).toBe('fix the build please');
    act(() => q<HTMLButtonElement>('.wd-dictation-insert')!.click());
    expect(onType).toHaveBeenCalledWith('fix the build please', false, true);
  });

  it('Shift+Enter is a new line (the browser’s), Alt+Enter inserts', async () => {
    const { onType } = await open();
    act(() => FakeRecognition.last.hear('one', true));
    press('Enter', { shiftKey: true });
    expect(onType).not.toHaveBeenCalled();
    press('Enter', { altKey: true });
    expect(onType).toHaveBeenCalledWith('one', false, true);
  });

  it('Esc discards: nothing is typed', async () => {
    const { onType, onClose } = await open();
    act(() => FakeRecognition.last.hear('never mind', true));
    press('Escape');
    expect(onType).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it('voice commands at the end: "new line" goes on, "send it" sends, "cancel" discards', async () => {
    const { onType } = await open();
    const rec = FakeRecognition.last;
    act(() => rec.hear('first new line', true));
    expect(area().value).toBe('first\n');
    act(() => rec.hear('second send it', true));
    expect(onType).toHaveBeenCalledWith('first\nsecond', true, true);

    act(() => root.unmount());
    root = createRoot(container);
    const again = await open();
    act(() => FakeRecognition.last.hear('oops cancel', true));
    expect(again.onType).not.toHaveBeenCalled();
    expect(again.onClose).toHaveBeenCalled();
  });

  it('never sends on its own: a minute of silence only stops listening, the text stays', async () => {
    const { onType, onClose } = await open();
    // After it opened (that awaits a real timer); the phrase sets the silence timer again, a fake one now.
    vi.useFakeTimers();
    try {
      act(() => FakeRecognition.last.hear('half a thought', true));
      await act(async () => {
        vi.advanceTimersByTime(61_000);
      });
      expect(q('.wd-dictation-status')!.textContent).toContain('Mic off');
      expect(q('.wd-dictation-problem')!.textContent).toMatch(/silence/);
      expect(area().value).toBe('half a thought');
      expect(onType).not.toHaveBeenCalled();
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('the mic button turns listening off and on', async () => {
    await open();
    const first = FakeRecognition.last;
    act(() => q<HTMLButtonElement>('.wd-dictation-mic')!.click());
    expect(first.aborted).toBe(true);
    expect(q('.wd-dictation-mic')!.getAttribute('aria-pressed')).toBe('false');
    act(() => q<HTMLButtonElement>('.wd-dictation-mic')!.click());
    await settle();
    expect(FakeRecognition.instances.length).toBe(2);
    expect(q('.wd-dictation-mic')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('the engine fails on its first start (no permission, no service): a plain text box with the system’s dictation', async () => {
    const { onType } = await open('windows');
    act(() => FakeRecognition.last.fail('service-not-allowed'));
    expect(q('.wd-dictation-problem')!.textContent).toMatch(/Win\+H/);
    expect(q('.wd-dictation-mic')).toBeNull();
    // Still a box that types into the terminal.
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      set.call(area(), 'typed instead');
      area().dispatchEvent(new Event('input', { bubbles: true }));
    });
    press('Enter');
    expect(onType).toHaveBeenCalledWith('typed instead', true, false);
  });

  it('no engine at all: the hint from the start (macOS: Fn twice); nothing listens', async () => {
    await open('mac', {});
    expect(q('.wd-dictation-problem')!.textContent).toMatch(/Fn twice/);
    expect(FakeRecognition.instances.length).toBe(0);
  });

  it('closes its microphone when the box goes', async () => {
    await open();
    const rec = FakeRecognition.last;
    act(() => root.unmount());
    root = createRoot(container);
    expect(rec.aborted).toBe(true);
  });

  it('Send with an empty box does nothing — by Enter, the button or "send it" — and the box stays open', async () => {
    const { onType, onClose } = await open();
    press('Enter');
    act(() => q<HTMLButtonElement>('.wd-dictation-send')!.click());
    act(() => FakeRecognition.last.hear('send it', true));
    expect(onType).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(q('.wd-dictation')).not.toBeNull();
    // The same box goes on: a phrase after it sends as usual.
    act(() => FakeRecognition.last.hear('now the real one', true));
    press('Enter');
    expect(onType).toHaveBeenCalledWith('now the real one', true, true);
  });

  it('a kept box comes back with its text and the mic off; its text is reported as it changes', async () => {
    const onDraft = vi.fn();
    await open('mac', { webkitSpeechRecognition: FakeRecognition }, { initialText: 'half a thought', listenAtOnce: false, onDraft });
    expect(area().value).toBe('half a thought');
    expect(FakeRecognition.instances.length).toBe(0);
    expect(q('.wd-dictation-mic')!.getAttribute('aria-pressed')).toBe('false');
    expect(q('.wd-dictation-status')!.textContent).toContain('Mic off');
    act(() => q<HTMLButtonElement>('.wd-dictation-mic')!.click());
    await settle();
    act(() => FakeRecognition.last.hear('and the rest', true));
    expect(onDraft).toHaveBeenLastCalledWith('half a thought and the rest', true);
  });

  it('sends what you see, the phrase still being heard too — once — by Enter or the Send button', async () => {
    const { onType } = await open();
    const rec = FakeRecognition.last;
    act(() => rec.hear('run the tests', true));
    act(() => rec.hear('and push', false));
    press('Enter');
    expect(onType).toHaveBeenCalledTimes(1);
    expect(onType).toHaveBeenCalledWith('run the tests and push', true, true);

    act(() => root.unmount());
    root = createRoot(container);
    const again = await open();
    act(() => FakeRecognition.last.hear('just this', false));
    act(() => q<HTMLButtonElement>('.wd-dictation-send')!.click());
    expect(again.onType).toHaveBeenCalledWith('just this', true, true);
  });

  it('"send it" after its phrase was heard as interim sends the words once, without "send it"; alone into an empty box, nothing', async () => {
    const { onType } = await open();
    const rec = FakeRecognition.last;
    act(() => rec.hear('fix the build', false));
    act(() => rec.hear('fix the build send it', false));
    act(() => rec.hear('fix the build send it', true));
    expect(onType.mock.calls).toEqual([['fix the build', true, true]]);

    act(() => root.unmount());
    root = createRoot(container);
    const again = await open();
    act(() => FakeRecognition.last.hear('send it', false));
    act(() => FakeRecognition.last.hear('send it', true));
    expect(again.onType).not.toHaveBeenCalled();
    expect(again.onClose).not.toHaveBeenCalled();
    expect(area().value).toBe('');
  });

  it('a fatal error after it listened (the network gone): the mic off with the problem said, and it can listen again', async () => {
    const { render } = await open();
    const rec = FakeRecognition.last;
    act(() => rec.onstart?.());
    act(() => rec.hear('half a thought', true));
    act(() => rec.fail('network'));
    expect(q('.wd-dictation-problem')!.textContent).toMatch(/could not be reached/);
    expect(q('.wd-dictation-status')!.textContent).toContain('Mic off');
    expect(area().value).toBe('half a thought');
    // The shortcut again (PtyView bumps `toggle`): listening comes back.
    render({ toggle: 1 });
    await settle();
    expect(FakeRecognition.instances.length).toBe(2);
    expect(q('.wd-dictation-mic')!.getAttribute('aria-pressed')).toBe('true');
  });

  it('the shortcut while open turns the mic off, then on', async () => {
    const { render } = await open();
    const first = FakeRecognition.last;
    render({ toggle: 1 });
    expect(first.aborted).toBe(true);
    expect(q('.wd-dictation-status')!.textContent).toContain('Mic off');
    render({ toggle: 2 });
    await settle();
    expect(FakeRecognition.instances.length).toBe(2);
  });

  it('the page hidden: the microphone goes off, the text stays', async () => {
    await open();
    const rec = FakeRecognition.last;
    act(() => rec.hear('kept', true));
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      act(() => {
        document.dispatchEvent(new Event('visibilitychange'));
      });
    } finally {
      vis.mockRestore();
    }
    expect(rec.aborted).toBe(true);
    expect(q('.wd-dictation-status')!.textContent).toContain('Mic off');
    expect(area().value).toBe('kept');
  });

  it('not typed (the session exited): the box stays with its text — the phrase being heard too — the mic off, and why', async () => {
    const onType = vi.fn((_text: string, _submit: boolean, _spoken: boolean): string | null => 'The session has exited.');
    const { onClose } = await open('mac', { webkitSpeechRecognition: FakeRecognition }, {}, onType);
    const rec = FakeRecognition.last;
    act(() => rec.hear('rerun', true));
    act(() => rec.hear('the tests', false));
    press('Enter');
    expect(onType).toHaveBeenCalledWith('rerun the tests', true, true);
    expect(onClose).not.toHaveBeenCalled();
    expect(area().value).toBe('rerun the tests');
    expect(q('.wd-dictation-problem')!.textContent).toMatch(/exited/);
    expect(rec.aborted).toBe(true);
  });

  it('the mic button says what it does: "Stop listening" while it listens, "Listen" when it doesn’t', async () => {
    await open();
    act(() => FakeRecognition.last.onstart?.());
    const mic = () => q<HTMLButtonElement>('.wd-dictation-mic')!;
    expect(mic().textContent).toBe('■ Stop listening');
    expect(mic().title).toBe("Stop listening (⌘')");
    act(() => mic().click());
    expect(mic().textContent).toBe('● Listen');
    expect(mic().title).toBe("Listen (⌘')");
    expect(mic().getAttribute('aria-pressed')).toBe('false');
    expect(q('.wd-dictation-keys')!.textContent).toMatch(/typing stops the mic/);
  });

  it('typing while it listens stops the mic; what was still being heard is kept as text; Listen adds at the end again', async () => {
    const { onType } = await open();
    const rec = FakeRecognition.last;
    act(() => rec.onstart?.());
    act(() => rec.hear('fix the bild', true));
    act(() => rec.hear('and then', false));
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      set.call(area(), 'fix the build');
      area().dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(rec.aborted).toBe(true);
    expect(area().value).toBe('fix the build and then');
    expect(q('.wd-dictation-interim')).toBeNull();
    expect(q('.wd-dictation-status')!.textContent).toContain('Mic off');
    // A phrase of the stopped recognizer, late, adds nothing.
    act(() => rec.hear('stray words', true));
    expect(area().value).toBe('fix the build and then');
    // Listening again adds at the end.
    act(() => q<HTMLButtonElement>('.wd-dictation-mic')!.click());
    await settle();
    act(() => FakeRecognition.last.hear('please', true));
    expect(area().value).toBe('fix the build and then please');
    expect(onType).not.toHaveBeenCalled();
  });

  it('a click in the text while it listens (to put the caret there) stops the mic too, keeping what was being heard', async () => {
    await open();
    const rec = FakeRecognition.last;
    act(() => rec.onstart?.());
    act(() => rec.hear('half a', false));
    act(() => {
      area().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(rec.aborted).toBe(true);
    expect(area().value).toBe('half a');
    expect(q('.wd-dictation-mic')!.getAttribute('aria-pressed')).toBe('false');
    // With the mic off, a click is just a click.
    act(() => {
      area().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    });
    expect(FakeRecognition.instances.length).toBe(1);
    expect(area().value).toBe('half a');
  });
  describe('spoken: whether speech went into what it types (the agent is told: DICTATED_MARKER)', () => {
    const typeIn = (value: string) =>
      act(() => {
        const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
        set.call(area(), value);
        area().dispatchEvent(new Event('input', { bubbles: true }));
      });

    it('typed only: false, by Send and by Insert', async () => {
      const { onType } = await open();
      typeIn('ls -la');
      press('Enter');
      expect(onType).toHaveBeenCalledWith('ls -la', true, false);
      act(() => root.unmount());
      root = createRoot(container);
      const again = await open();
      typeIn('just typed');
      act(() => q<HTMLButtonElement>('.wd-dictation-insert')!.click());
      expect(again.onType).toHaveBeenCalledWith('just typed', false, false);
    });

    it('a final phrase, then fixed by hand: still true', async () => {
      const { onType } = await open();
      act(() => FakeRecognition.last.hear('fix the bild', true));
      typeIn('fix the build');
      act(() => q<HTMLButtonElement>('.wd-dictation-insert')!.click());
      expect(onType).toHaveBeenCalledWith('fix the build', false, true);
    });

    it('only the phrase still being heard, kept by typing: true', async () => {
      const { onType } = await open();
      act(() => FakeRecognition.last.hear('half heard', false));
      typeIn('x');
      press('Enter');
      expect(onType).toHaveBeenCalledWith('x half heard', true, true);
    });

    it('"new line" alone adds no words: typed text after it is still false', async () => {
      const { onType } = await open();
      typeIn('typed');
      act(() => q<HTMLButtonElement>('.wd-dictation-mic')!.click());
      await settle();
      act(() => FakeRecognition.last.hear('new line', true));
      press('Enter');
      expect(onType).toHaveBeenCalledWith('typed\n', true, false);
    });

    it('a kept box carries it: given, sent as true; reported with its text', async () => {
      const onDraft = vi.fn();
      const { onType } = await open(
        'mac',
        { webkitSpeechRecognition: FakeRecognition },
        { initialText: 'said before', initialSpoken: true, listenAtOnce: false, onDraft },
      );
      expect(onDraft).toHaveBeenLastCalledWith('said before', true);
      press('Enter');
      expect(onType).toHaveBeenCalledWith('said before', true, true);
    });
  });
});
