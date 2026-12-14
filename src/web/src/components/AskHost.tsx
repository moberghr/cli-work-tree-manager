import { useEffect, useRef, useState } from 'react';
import { answer, attachAskHost, splitQuestion, type Question } from '../state/ask.js';
import { Button } from '../ui/index.js';
import { Dialog } from '../ui/Dialog.js';

/**
 * Shows `ask`'s questions (state/ask.ts) as an in-page dialog over every other one: its title, its text, what
 * it lists. Enter / OK says yes, Esc / Cancel / a click outside says no. Its keys stop here (Dialog), so a
 * modal under it (Submit your review) doesn't close with it.
 */
export function AskHost() {
  const [question, setQuestion] = useState<Question | null>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  useEffect(() => attachAskHost(setQuestion), []);
  if (!question) return null;
  const { title, text } = splitQuestion(question);
  const items = question.items ?? [];
  return (
    <Dialog
      role="alertdialog"
      over
      className="wd-ask"
      title={title}
      describedBy={text ? 'wd-ask-text' : undefined}
      onClose={() => answer(false)}
      initialFocus={okRef}
      footer={
        <>
          <Button onClick={() => answer(false)}>Cancel</Button>
          <Button variant={question.danger ? 'danger' : 'primary'} ref={okRef} onClick={() => answer(true)}>
            {question.ok ?? 'OK'}
          </Button>
        </>
      }
    >
      {text || items.length ? (
        <>
          {text && (
            <p id="wd-ask-text" className="wd-ask-text">
              {text}
            </p>
          )}
          {items.length > 0 && (
            <ul className="wd-ask-items">
              {items.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          )}
        </>
      ) : null}
    </Dialog>
  );
}
