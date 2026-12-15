/**
 * Images pasted into New worktree's prompt, as Claude Code shows them: `[Image #N]` where you pasted, the image itself
 * kept by dirigent web until the session's agent starts (core/sessions/pasted-images.ts). Pure.
 */

/** One pasted image in the dialog: its number in the text, its preview, and dirigent web's id once it is kept. */
export interface PastedImage {
  n: number;
  url: string;
  id?: string;
  error?: string;
}

export const imageMarker = (n: number): string => `[Image #${n}]`;

/** The images of a paste, or none: text wins (the terminal's rule, PtyView `onPaste`), so a paste with text is text. */
export function clipboardImages(data: Pick<DataTransfer, 'getData' | 'items'> | null): File[] {
  if (!data || data.getData('text/plain')) return [];
  return Array.from(data.items ?? [])
    .filter((i) => i.kind === 'file' && i.type.startsWith('image/'))
    .map((i) => i.getAsFile())
    .filter((f): f is File => f !== null);
}

/** `text` with `insert` put over the selection `[start, end)`, and where the caret goes after it. */
export function insertAt(text: string, start: number, end: number, insert: string): { text: string; caret: number } {
  return { text: text.slice(0, start) + insert + text.slice(end), caret: start + insert.length };
}

/** `text` without image `n`'s marker (and one space after it, as a paste put there). */
export function withoutMarker(text: string, n: number): string {
  const m = imageMarker(n);
  return text.split(`${m} `).join('').split(m).join('');
}

/**
 * What is sent: the kept images whose marker is still in the text, in the order they were pasted, and the text with
 * them numbered 1, 2, … — the numbers Claude Code gives them as they are pasted in. A marker deleted from the text
 * drops its image; an image not kept (failed) is never sent.
 */
export function imagesToSend(text: string, images: readonly PastedImage[]): { prompt: string; ids: string[] } {
  const kept = images.filter((i) => i.id && text.includes(imageMarker(i.n)));
  const renumber = new Map(kept.map((i, k) => [i.n, k + 1]));
  const prompt = text.replace(/\[Image #(\d+)\]/g, (m, d: string) => {
    const to = renumber.get(Number(d));
    return to === undefined ? m : imageMarker(to);
  });
  return { prompt, ids: kept.map((i) => i.id!) };
}
