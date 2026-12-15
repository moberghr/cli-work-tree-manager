import { useCallback, useState } from 'react';
import { answerPermission, type AnswerRequest, type SessionSummary } from '../../api/client.js';
import { agentName } from '../../state/session-display.js';
import { Button } from '../../ui/index.js';

/** Sends an answer to a session's permission prompt (`POST /api/sessions/:id/answer`); tests swap it. */
export type AnswerPrompt = (id: string, req: AnswerRequest) => Promise<unknown>;

/**
 * Allow / Deny for permission prompts, the one way the dashboard answers them (the Inbox's rows, the rail's card):
 * per session the answer being sent, and why the server refused one (it types only when the prompt on screen is
 * still the one you were shown: attention-inbox.md, "Answering permission prompts").
 */
export function usePermissionAnswer(onAnswer: AnswerPrompt = answerPermission) {
  const [answering, setAnswering] = useState<Record<string, 'allow' | 'deny'>>({});
  const [answerError, setAnswerError] = useState<Record<string, string>>({});
  /** Send it; true once the server typed it (the rail's card then closes), false when refused (said in `answerError`). */
  const answer = useCallback(
    (s: SessionSummary, choice: 'allow' | 'deny'): Promise<boolean> => {
      const request = s.attention?.request;
      if (!request) return Promise.resolve(false);
      setAnswering((a) => ({ ...a, [s.id]: choice }));
      setAnswerError(({ [s.id]: _, ...rest }) => rest);
      return onAnswer(s.id, { answer: choice, request })
        .then(
          () => true,
          (err: unknown) => {
            setAnswerError((e) => ({ ...e, [s.id]: err instanceof Error ? err.message : String(err) }));
            return false;
          },
        )
        .finally(() => setAnswering(({ [s.id]: _, ...rest }) => rest));
    },
    [onAnswer],
  );
  return { answering, answerError, answer };
}

/** The two buttons: Allow presses Yes in its terminal, Deny says No. */
export function AllowDenyButtons({
  session,
  answering,
  onAnswer,
}: {
  session: SessionSummary;
  answering: 'allow' | 'deny' | undefined;
  onAnswer: (s: SessionSummary, choice: 'allow' | 'deny') => unknown;
}) {
  return (
    <>
      <Button
        variant="row"
        className="wd-row-action-allow"
        disabled={!!answering}
        onClick={() => void onAnswer(session, 'allow')}
        title="Press Yes in its terminal — only if the prompt on screen is still this one"
      >
        {answering === 'allow' ? 'Allowing…' : 'Allow'}
      </Button>
      <Button
        variant="row"
        danger
        disabled={!!answering}
        onClick={() => void onAnswer(session, 'deny')}
        title={`Say No; ${agentName(session)} stops and waits for you to say what to do instead`}
      >
        {answering === 'deny' ? 'Denying…' : 'Deny'}
      </Button>
    </>
  );
}
