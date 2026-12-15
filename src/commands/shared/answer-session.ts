import chalk from 'chalk';
import { callWorkWeb } from '../../core/platform/web-discovery.js';
import { readStatus } from '../../core/status/session-status.js';
import { answersFromChoices, pendingQuestions, pendingRequest, questionsText } from '../../core/sessions/session-control.js';

/**
 * Show, or answer, what session `id` waits on: shared by `dirigent answer` and `dirigent child answer`. Prints as it goes;
 * ok false when there was nothing to answer, the answer didn't fit it, or dirigent web refused.
 */
export async function answerSession(
  id: string,
  label: string,
  how: { allow: boolean; deny: boolean; choose: string[] },
): Promise<{ ok: boolean }> {
  const fail = (m: string) => (console.error(chalk.red(m)), { ok: false });
  const status = readStatus(id);
  const questions = pendingQuestions(status);
  if (questions) {
    if (how.allow || how.deny) return fail(`${label} asks a question, not for permission: answer it with --choose.`);
    if (!how.choose.length) {
      console.log(questionsText(questions));
      console.error(chalk.gray(`Answer with --choose <option number or your words>${questions.length > 1 ? ', once per question' : ''}.`));
      return { ok: true };
    }
    const checked = answersFromChoices(questions, how.choose);
    if (!checked.ok) return fail(`${label}: ${checked.error}`);
    // The questions it was shown go along: the route refuses if the menu changed meanwhile.
    const r = await callWorkWeb<{ ok: true }>('POST', `/api/sessions/${id}/answer`, { answers: checked.answers, questions });
    if (!r.ok) return fail(r.error);
    console.log(
      `Answered: ${questions
        .map((q, i) => {
          const a = checked.answers[i];
          return `${q.question} → ${'option' in a ? q.options[a.option - 1].label : a.text}`;
        })
        .join('; ')}`,
    );
    return { ok: true };
  }
  const request = pendingRequest(status);
  if (!request) {
    console.error(chalk.yellow(`${label} isn't waiting on a permission prompt or a question.`));
    return { ok: false };
  }
  if (how.choose.length) return fail(`${label} asks for permission, not a question: answer it with --allow or --deny.`);
  const what = `${request.tool}: ${request.detail}`;
  if (!how.allow && !how.deny) {
    console.log(what);
    console.error(chalk.gray('Answer with --allow or --deny.'));
    return { ok: true };
  }
  // The request it was shown goes along: the route refuses if the prompt changed meanwhile.
  const r = await callWorkWeb<{ ok: true }>('POST', `/api/sessions/${id}/answer`, { answer: how.allow ? 'allow' : 'deny', request });
  if (!r.ok) return fail(r.error);
  console.log(`${how.allow ? 'Allowed' : 'Denied'}: ${what}`);
  return { ok: true };
}
