import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeStatusEvent } from '../../../../src/core/agents/claude/hooks.js';
import { checkQuestionMenu, parseQuestions, pendingQuestions, questionMenuKeys } from '../../../../src/core/agents/claude/questions.js';
import type { TranscriptEntry } from '../../../../src/core/agents/claude/transcript.js';
import type { SessionQuestion } from '../../../../src/core/api-types.js';

const ask = (id: string, questions: unknown): TranscriptEntry => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id, name: 'AskUserQuestion', input: { questions } }] },
});
const result = (id: string): TranscriptEntry => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] },
});
const prompt = (text: string): TranscriptEntry => ({ type: 'user', message: { content: text } });

const COLOUR = {
  question: 'Pick a colour',
  header: 'Colour',
  multiSelect: false,
  options: [
    { label: 'Red', description: 'Pick red' },
    { label: 'Green', description: 'Pick green' },
    { label: 'Blue', description: 'Pick blue' },
  ],
};
const SIZE = { question: 'Pick a size', header: 'Size', multiSelect: false, options: [{ label: 'Small' }, { label: 'Large' }] };
const one: SessionQuestion[] = [COLOUR];
const two: SessionQuestion[] = [COLOUR, SIZE];

// Claude Code 2.1.323's menu, as a real terminal drew it (the test that measured the keys).
const MENU = `────────────────────────────────────────
 ☐ Colour
Pick a colour
❯ 1. Red
     Pick red
  2. Green
     Pick green
  3. Blue
     Pick blue
  4. Type something.
────────────────────────────────────────
  5. Chat about this
Enter to select · ↑/↓ to navigate · Esc to cancel`;
const SECOND = `←  ☒ Colour  ☐ Size  ✔ Submit  →
Pick a colour
❯ 1. Red  2. Green  3. Blue
Pick a size
❯ 1. Small
  2. Large
Enter to select · Tab/Arrow keys to navigate · Esc to cancel`;

describe('the question menu Claude waits on (AskUserQuestion), from its transcript', () => {
  it('its questions, as the call asked them', () => {
    expect(pendingQuestions([prompt('ask me'), ask('q', [COLOUR])])).toEqual(one);
  });

  it('none once it has its answer, nor from a turn a prompt ended', () => {
    expect(pendingQuestions([ask('q', [COLOUR]), result('q')])).toBeNull();
    expect(pendingQuestions([ask('q', [COLOUR]), prompt('never mind')])).toBeNull();
    expect(pendingQuestions([])).toBeNull();
  });

  it('a call whose input it cannot read is none (no options, no question)', () => {
    expect(parseQuestions({ questions: [{ question: 'x', options: [] }] })).toBeNull();
    expect(parseQuestions({ questions: [{ options: [{ label: 'a' }] }] })).toBeNull();
    expect(parseQuestions(null)).toBeNull();
  });
});

describe('answering the menu by keystroke', () => {
  it('only while the screen shows that very menu, at its first question', () => {
    expect(checkQuestionMenu(MENU, one)).toEqual({ ok: true });
    expect(checkQuestionMenu('❯ ', one)).toEqual({ ok: false, reason: 'no-menu' });
    expect(checkQuestionMenu(MENU, [{ ...COLOUR, question: 'Pick a shape' }])).toEqual({ ok: false, reason: 'other-menu' });
    // Its first question already answered in the terminal: the keys would land on the second.
    expect(checkQuestionMenu(SECOND, two)).toEqual({ ok: false, reason: 'other-menu' });
    expect(checkQuestionMenu(MENU, [{ ...COLOUR, multiSelect: true }])).toEqual({ ok: false, reason: 'multi-select' });
  });

  it('an option\'s number; your words after "Type something" and Enter; several questions then Submit (measured)', () => {
    expect(questionMenuKeys(one, [{ option: 2 }])).toEqual(['2']);
    expect(questionMenuKeys(one, [{ text: 'Purple' }])).toEqual(['4', 'Purple', '\r']);
    expect(questionMenuKeys(two, [{ option: 2 }, { option: 1 }])).toEqual(['2', '1', '1']);
    expect(questionMenuKeys(two, [{ option: 1 }, { text: 'one\nline' }])).toEqual(['1', '3', 'one line', '\r', '1']);
  });
});

describe('the "idle at its prompt" notification while a menu is open', () => {
  it('says the menu waits on you, with what it asks (reported: it was read as an interrupted turn)', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'q-')), 't.jsonl');
    fs.writeFileSync(file, [prompt('ask me'), ask('q', [COLOUR])].map((e) => JSON.stringify(e)).join('\n') + '\n');
    expect(claudeStatusEvent('notify', { notification_type: 'idle_prompt', transcript_path: file })).toEqual({
      kind: 'notification',
      type: 'question',
      message: 'Pick a colour',
      questions: one,
    });
  });
});
