import { describe, expect, it } from 'vitest';
import { clipboardImages, imagesToSend, insertAt, withoutMarker, type PastedImage } from '../../src/web/src/state/pasted-images.js';

const img = (n: number, id?: string): PastedImage => ({ n, url: `blob:${n}`, ...(id ? { id } : {}) });

describe('New worktree pasted images, as Claude Code numbers them', () => {
  it('sends the kept ones still in the text, in order, the text renumbered 1, 2, …', () => {
    const text = 'look at [Image #1] and [Image #3], not [Image #2]';
    // #2 failed to be kept: never sent, its marker left as it is; #3 becomes #2 (Claude's second paste).
    expect(imagesToSend(text, [img(1, 'a'), img(2), img(3, 'c')])).toEqual({
      prompt: 'look at [Image #1] and [Image #2], not [Image #2]',
      ids: ['a', 'c'],
    });
  });

  it('a marker deleted from the text drops its image', () => {
    expect(imagesToSend('only [Image #2]', [img(1, 'a'), img(2, 'b')])).toEqual({ prompt: 'only [Image #1]', ids: ['b'] });
  });

  it('removing an image takes its marker (and the space a paste put after it) out', () => {
    expect(withoutMarker('[Image #1] fix [Image #2] this', 1)).toBe('fix [Image #2] this');
    expect(withoutMarker('fix [Image #2]', 2)).toBe('fix ');
  });

  it('a paste goes over the selection, the caret after it', () => {
    expect(insertAt('fix this bug', 4, 8, '[Image #1] ')).toEqual({ text: 'fix [Image #1]  bug', caret: 15 });
  });

  it('a paste with text is text (the terminal rule); images only otherwise', () => {
    const file = new File([new Uint8Array([1])], 'x.png', { type: 'image/png' });
    const data = (text: string, ...types: string[]) => ({
      getData: () => text,
      items: types.map((type) => ({ kind: 'file', type, getAsFile: () => file })) as unknown as DataTransferItemList,
    });
    expect(clipboardImages(data('', 'image/png', 'image/png'))).toEqual([file, file]);
    expect(clipboardImages(data('hello', 'image/png'))).toEqual([]);
    expect(clipboardImages(data('', 'application/pdf'))).toEqual([]);
    expect(clipboardImages(null)).toEqual([]);
  });
});
