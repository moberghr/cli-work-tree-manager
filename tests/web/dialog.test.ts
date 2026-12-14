// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Button, Input } from '../../src/web/src/ui/index.js';
import { Dialog, type DialogProps } from '../../src/web/src/ui/Dialog.js';
import { modalOpen } from '../../src/web/src/state/modal-open.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** The one dialog every dialog is (ui/Dialog.tsx): a title, a body, its buttons on the right. */
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const footer = createElement('span', null, createElement(Button, null, 'Cancel'), createElement(Button, { variant: 'primary' }, 'Save'));
const show = (props: Partial<DialogProps> = {}) => {
  const onClose = props.onClose ?? vi.fn();
  act(() =>
    root.render(
      createElement(Dialog, { title: 'Rename', footer, ...props, onClose }, 'children' in props ? props.children : 'Its new name.'),
    ),
  );
  return onClose as ReturnType<typeof vi.fn>;
};
const box = () => container.querySelector<HTMLElement>('.wd-modal')!;
const key = (el: Element, k: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })));
const button = (label: string) => [...container.querySelectorAll('button')].find((b) => b.textContent === label)!;

describe('Dialog', () => {
  it('a modal dialog named by its title: header, body, footer; the shortcuts stop while it is open', () => {
    show();
    expect(box().getAttribute('role')).toBe('dialog');
    expect(box().getAttribute('aria-modal')).toBe('true');
    expect(box().getAttribute('aria-label')).toBe('Rename');
    expect(box().parentElement!.className).toBe('wd-modal-backdrop');
    expect(box().className).toBe('wd-modal'); // md: no size class
    expect([...box().children].map((c) => c.className)).toEqual(['wd-modal-header', 'wd-modal-body', 'wd-modal-footer']);
    expect(box().querySelector('h2')!.textContent).toBe('Rename');
    expect(modalOpen()).toBe(true);
  });

  it('a size, the page’s class beside the shared one, a layer over other dialogs; no body when it has none', () => {
    show({ size: 'xl', className: 'wd-whats-new', over: true, children: null });
    expect(box().className).toBe('wd-modal wd-modal-xl wd-whats-new');
    expect(box().parentElement!.className).toBe('wd-modal-backdrop wd-modal-backdrop-over');
    expect(box().querySelector('.wd-modal-body')).toBeNull();
  });

  it('Esc, the × and a click on the backdrop close it; a press inside let go outside does not', () => {
    const onClose = show();
    key(box(), 'Escape');
    act(() => button('×').click());
    const backdrop = box().parentElement!;
    act(() => {
      backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(3);
    act(() => {
      box().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('busy: nothing closes it, its × is disabled', () => {
    const onClose = show({ busy: true });
    key(box(), 'Escape');
    expect(button('×').disabled).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('its keys stop at it: a listener behind it (a dialog under it, the shortcuts) sees none', () => {
    const behind = vi.fn();
    document.addEventListener('keydown', behind);
    show();
    key(box(), 'Escape');
    key(box(), 'n');
    document.removeEventListener('keydown', behind);
    expect(behind).not.toHaveBeenCalled();
  });

  it('an alertdialog has no ×: its Cancel says no', () => {
    show({ role: 'alertdialog' });
    expect(box().getAttribute('role')).toBe('alertdialog');
    expect(container.querySelector('.wd-modal-close')).toBeNull();
  });

  it('focus on open: the main button; or where it is told; or a field that took it; back where it was on close', () => {
    const opener = document.createElement('button');
    document.body.appendChild(opener);
    opener.focus();
    show();
    expect(document.activeElement).toBe(button('Save'));
    act(() => root.render(createElement('div')));
    expect(document.activeElement).toBe(opener); // closed: back where it was

    function Told() {
      const cancel = useRef<HTMLButtonElement>(null);
      const f = createElement(
        'span',
        null,
        createElement(Button, { ref: cancel }, 'Cancel'),
        createElement(Button, { variant: 'danger' }, 'Delete'),
      );
      return createElement(Dialog, { title: 'Delete', footer: f, onClose: vi.fn(), initialFocus: cancel }, 'Sure?');
    }
    act(() => root.render(createElement(Told)));
    expect(document.activeElement).toBe(button('Cancel'));
    act(() => root.render(createElement('div')));

    show({ children: createElement(Input, { autoFocus: true, 'aria-label': 'Name' }) });
    expect(document.activeElement).toBe(container.querySelector('input'));
    opener.remove();
  });

  it('a form: Enter in a field submits it', () => {
    const onSubmit = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    show({ onSubmit });
    expect(box().tagName).toBe('FORM');
    act(() => void box().dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('a title that is not plain text names it by its label', () => {
    show({ title: createElement('span', null, 'Fork ', createElement('code', null, 'feat/x')), label: 'Fork feat/x' });
    expect(box().getAttribute('aria-label')).toBe('Fork feat/x');
  });
});
