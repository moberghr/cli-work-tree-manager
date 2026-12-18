import type { PermissionRequest, SessionQuestion } from '../api-types.js';

/**
 * What happened to a session's agent, in work's terms — from its hooks (an
 * agent's adapter turns its hook payloads into these: agents/), or from the
 * dashboard. session-status.ts applies them. Types only, so the agent
 * adapters and the status store can both name them.
 */
export type StatusEvent =
  | { kind: 'prompt'; prompt?: string }
  /** `failed`: the turn ended on an API error (Claude Code's StopFailure), its kind — `rate_limit`, `server_error`, …. */
  | { kind: 'stop'; lastMessage?: string; failed?: string }
  | {
      kind: 'notification';
      message?: string;
      request?: PermissionRequest;
      type?: string;
      /** It shows a question menu (Claude's AskUserQuestion): what it asks. */
      questions?: SessionQuestion[];
      /** A session a coordinator started, whose prompts its coordinator answers (`childPromptsToCoordinator`): not yours. */
      forCoordinator?: boolean;
    }
  /** Its permission prompt or question menu was answered from outside its terminal (`dirigent answer`, the Inbox). */
  | { kind: 'answered'; answer: 'allow' | 'deny' | 'question' }
  /** A Stop that handed the agent more to do (pending comments, a PR note): the turn goes on. */
  | { kind: 'continue'; what?: string };
