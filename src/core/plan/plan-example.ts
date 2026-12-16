/**
 * PURE — a complete plan and the format's description, as `dirigent plan schema` prints them (the description, then the
 * example) and the demo shows them. The example uses every part of the format, so an agent that copies its shape
 * misses nothing; `tests/core/plan/plan-example.test.ts` keeps it valid.
 */

import { PLAN_LIMITS } from './plan-elements.js';
import type { Plan } from './plan-types.js';

/** A realistic plan: scheduled sends in a chat app (TypeScript, Postgres, Drizzle). A new object on every call. */
export function examplePlan(): Plan {
  return {
    version: 1,
    title: 'Scheduled sends from the composer',
    intent: {
      ask: 'Let people pick a time in the composer and have the message sent then. The old "send later" drafts should go.',
      approach:
        'A new scheduled_messages table holds what waits to be sent. The composer posts to a new endpoint; the send worker, ' +
        'which already runs every 15 seconds, claims the due rows and posts each through the existing message path, which ' +
        'records the scheduled message it came from. The send-later drafts (messages.send_after) are moved into the new ' +
        'table and the column is dropped, so there is one way to send later.',
      alternatives: [
        {
          id: 'a1',
          title: 'Keep send-later drafts and add a time picker',
          whyNot: 'Drafts are per user and the poller scans all of them every minute; nothing stops two workers sending one.',
        },
        {
          id: 'a2',
          title: 'Delayed jobs in a queue (BullMQ)',
          whyNot: 'Adds Redis; editing or cancelling must find and remove the job, and the database row is the truth either way.',
        },
      ],
      outOfScope: [
        'Recurring schedules (every Monday at 9)',
        'Scheduling in threads and direct messages',
        'A time-zone picker: the browser zone is used',
      ],
      confidence: { level: 'medium', why: 'The claim query is new; the rest follows the existing message path.' },
    },
    dataModel: {
      entities: [
        {
          name: 'ScheduledMessage',
          change: 'new',
          table: 'scheduled_messages',
          source: 'src/db/schema/scheduled-messages.ts:1',
          summary: 'A message waiting to be sent at a chosen time.',
          fields: [
            { name: 'id', type: 'uuid', change: 'new', nullable: false, key: 'pk', default: 'gen_random_uuid()' },
            { name: 'userId', type: 'uuid', change: 'new', nullable: false, key: 'fk' },
            { name: 'channelId', type: 'uuid', change: 'new', nullable: false, key: 'fk' },
            { name: 'body', type: 'text', change: 'new', nullable: false },
            {
              name: 'sendAt',
              type: 'timestamptz',
              change: 'new',
              nullable: false,
              note: 'Stored in UTC; the composer sends an ISO time with its offset.',
            },
            {
              name: 'status',
              type: "text check (status in ('pending','sending','sent','cancelled','failed'))",
              change: 'new',
              nullable: false,
              default: "'pending'",
            },
            { name: 'attempts', type: 'int', change: 'new', nullable: false, default: '0' },
            { name: 'createdAt', type: 'timestamptz', change: 'new', nullable: false, default: 'now()' },
          ],
          indexes: [{ name: 'ix_scheduled_due', fields: ['status', 'sendAt'], unique: false, change: 'new' }],
          readBy: [
            { where: 'SendWorker.claimDue()', file: 'src/workers/send-worker.ts:40' },
            { where: 'scheduled.listForChannel()', file: 'src/services/scheduled.ts' },
          ],
          writtenBy: [
            { where: 'scheduled.create()', file: 'src/services/scheduled.ts' },
            { where: 'scheduled.cancel()', file: 'src/services/scheduled.ts' },
            { where: 'SendWorker.markSent()', file: 'src/workers/send-worker.ts' },
          ],
        },
        {
          name: 'Message',
          change: 'changed',
          table: 'messages',
          source: 'src/db/schema/messages.ts:8',
          summary: 'A message posted in a channel.',
          fields: [
            { name: 'id', type: 'uuid', nullable: false, key: 'pk' },
            { name: 'channelId', type: 'uuid', nullable: false, key: 'fk' },
            { name: 'authorId', type: 'uuid', nullable: false, key: 'fk' },
            {
              name: 'scheduledMessageId',
              type: 'uuid',
              change: 'new',
              nullable: true,
              key: 'fk',
              note: 'Set when the message was sent from a schedule; at most one message per scheduled message.',
            },
            {
              name: 'source',
              type: "text check (source in ('composer','api','scheduled'))",
              change: 'changed',
              nullable: false,
              default: "'composer'",
              was: "text check (source in ('composer','api')) not null default 'composer'",
            },
            {
              name: 'sendAfter',
              type: 'timestamptz',
              change: 'removed',
              nullable: true,
              note: 'The old send-later drafts; pending ones move to scheduled_messages in m3.',
            },
          ],
          indexes: [{ name: 'ux_messages_scheduled', fields: ['scheduledMessageId'], unique: true, change: 'new' }],
          readBy: [{ where: 'messages.list()', file: 'src/services/messages.ts:22' }],
          writtenBy: [{ where: 'messages.post()', file: 'src/services/messages.ts:51' }],
        },
        {
          name: 'User',
          change: 'existing',
          table: 'users',
          source: 'src/db/schema/users.ts:5',
          fields: [
            { name: 'id', type: 'uuid', nullable: false, key: 'pk' },
            { name: 'displayName', type: 'text', nullable: false },
          ],
          indexes: [],
          readBy: [],
          writtenBy: [],
        },
        {
          name: 'Channel',
          change: 'existing',
          table: 'channels',
          source: 'src/db/schema/channels.ts:5',
          fields: [
            { name: 'id', type: 'uuid', nullable: false, key: 'pk' },
            { name: 'name', type: 'text', nullable: false },
          ],
          indexes: [],
          readBy: [],
          writtenBy: [],
        },
      ],
      relations: [
        { id: 'r1', from: 'ScheduledMessage', to: 'User', kind: 'n-1', via: 'userId', onDelete: 'cascade', change: 'new' },
        { id: 'r2', from: 'ScheduledMessage', to: 'Channel', kind: 'n-1', via: 'channelId', onDelete: 'cascade', change: 'new' },
        {
          id: 'r3',
          from: 'Message',
          to: 'ScheduledMessage',
          kind: '1-1',
          via: 'scheduledMessageId',
          onDelete: 'set null',
          change: 'new',
          note: 'Deleting a scheduled message keeps the message it sent.',
        },
      ],
      migration: [
        {
          id: 'm1',
          title: 'Add scheduled_messages',
          detail: 'The table, its foreign keys to users and channels, and the due index.',
          sql: 'CREATE TABLE scheduled_messages (…);\nCREATE INDEX ix_scheduled_due ON scheduled_messages (status, send_at);',
          file: 'drizzle/0042_scheduled_messages.sql',
          destructive: false,
          lock: 'None on existing tables.',
          rollback: 'DROP TABLE scheduled_messages;',
        },
        {
          id: 'm2',
          title: 'Link messages to their schedule and widen source',
          sql:
            'ALTER TABLE messages ADD COLUMN scheduled_message_id uuid NULL REFERENCES scheduled_messages(id) ON DELETE SET NULL;\n' +
            'CREATE UNIQUE INDEX CONCURRENTLY ux_messages_scheduled ON messages (scheduled_message_id);\n' +
            "ALTER TABLE messages DROP CONSTRAINT messages_source_check, ADD CONSTRAINT messages_source_check CHECK (source IN ('composer','api','scheduled')) NOT VALID;",
          file: 'drizzle/0043_messages_scheduled.sql',
          destructive: false,
          backfill: "UPDATE messages SET source = 'scheduled' WHERE send_after IS NOT NULL AND status = 'sent'; in batches of 5,000.",
          lock: 'A brief ACCESS EXCLUSIVE for the column and the constraint; the index is built concurrently.',
          rollback: 'Drop the index and the column; put the old check back after setting scheduled rows to api.',
        },
        {
          id: 'm3',
          title: 'Move send-later drafts and drop send_after',
          detail: 'Copies every pending draft with a send_after into scheduled_messages, then drops the column, in one transaction.',
          sql:
            'INSERT INTO scheduled_messages (user_id, channel_id, body, send_at)\n' +
            "  SELECT author_id, channel_id, body, send_after FROM messages WHERE send_after IS NOT NULL AND status = 'draft';\n" +
            "DELETE FROM messages WHERE send_after IS NOT NULL AND status = 'draft';\n" +
            'ALTER TABLE messages DROP COLUMN send_after;',
          file: 'drizzle/0044_drop_send_after.sql',
          destructive: true,
          lock: 'ACCESS EXCLUSIVE on messages for the drop; no table rewrite.',
          rollback: 'Re-add send_after and copy the still-pending rows back as drafts; drafts sent since stay sent.',
        },
      ],
    },
    code: {
      behaviours: [
        {
          id: 'b1',
          claim: 'A channel member can pick a time in the composer and the message is saved to be sent then.',
          calls: [
            { id: 'c1', depth: 0, mark: 'new', text: 'POST /api/channels/:id/scheduled', file: 'src/api/scheduled.ts', line: 12 },
            { id: 'c2', depth: 1, mark: 'context', text: 'requireChannelMember(user, channel)', file: 'src/api/auth.ts', line: 30 },
            { id: 'c3', depth: 1, mark: 'new', text: 'scheduled.create({ body, sendAt })', file: 'src/services/scheduled.ts' },
            {
              id: 'c4',
              depth: 2,
              mark: 'new',
              text: 'validateSendAt(sendAt)',
              file: 'src/services/scheduled.ts',
              note: 'Refuses a time in the past or more than 30 days ahead.',
            },
            { id: 'c5', depth: 2, mark: 'context', text: 'db.insert(scheduledMessages)' },
          ],
          files: [
            { path: 'src/api/scheduled.ts', change: 'new' },
            { path: 'src/services/scheduled.ts', change: 'new' },
            { path: 'src/web/composer/SendLater.tsx', change: 'new' },
            { path: 'src/web/composer/Composer.tsx', change: 'changed' },
          ],
        },
        {
          id: 'b2',
          claim: 'At the chosen time the worker sends each due message once, even with two workers running.',
          calls: [
            { id: 'c1', depth: 0, mark: 'changed', text: 'SendWorker.tick()', file: 'src/workers/send-worker.ts', line: 18 },
            {
              id: 'c2',
              depth: 1,
              mark: 'new',
              text: 'claimDue(now, 50)',
              file: 'src/workers/send-worker.ts',
              note: "UPDATE … SET status = 'sending' WHERE id IN (SELECT … FOR UPDATE SKIP LOCKED) RETURNING *",
            },
            { id: 'c3', depth: 1, mark: 'removed', text: 'sendLaterDrafts()', file: 'src/workers/send-worker.ts', line: 61 },
            {
              id: 'c4',
              depth: 1,
              mark: 'context',
              text: "messages.post(channel, body, { source: 'scheduled' })",
              file: 'src/services/messages.ts',
              line: 51,
            },
            {
              id: 'c5',
              depth: 2,
              mark: 'changed',
              text: 'insertMessage(row)',
              file: 'src/services/messages.ts',
              note: 'Writes scheduled_message_id.',
            },
            { id: 'c6', depth: 1, mark: 'new', text: 'markSent(id, messageId)', file: 'src/workers/send-worker.ts' },
          ],
          files: [
            { path: 'src/workers/send-worker.ts', change: 'changed' },
            { path: 'src/services/messages.ts', change: 'changed' },
          ],
        },
        {
          id: 'b3',
          claim: 'Its author can see and cancel a message while it waits.',
          calls: [
            { id: 'c1', depth: 0, mark: 'new', text: 'GET /api/channels/:id/scheduled', file: 'src/api/scheduled.ts' },
            { id: 'c2', depth: 1, mark: 'new', text: 'scheduled.listForChannel(channel, user)', file: 'src/services/scheduled.ts' },
            { id: 'c3', depth: 0, mark: 'new', text: 'DELETE /api/scheduled/:id', file: 'src/api/scheduled.ts' },
            {
              id: 'c4',
              depth: 1,
              mark: 'new',
              text: 'scheduled.cancel(id, user)',
              file: 'src/services/scheduled.ts',
              note: 'Only its author, only while pending.',
            },
          ],
          files: [
            { path: 'src/api/scheduled.ts', change: 'new' },
            { path: 'src/web/channel/ScheduledList.tsx', change: 'new' },
          ],
        },
      ],
      contracts: [
        { id: 'k1', kind: 'endpoint', signature: 'POST /api/channels/:id/scheduled {body, sendAt} → ScheduledMessage', change: 'new' },
        { id: 'k2', kind: 'endpoint', signature: 'GET /api/channels/:id/scheduled → ScheduledMessage[]', change: 'new' },
        { id: 'k3', kind: 'endpoint', signature: 'DELETE /api/scheduled/:id', change: 'new' },
        { id: 'k4', kind: 'event', signature: 'message.created {…, scheduledMessageId?}', change: 'changed' },
        { id: 'k5', kind: 'type', signature: "MessageSource = 'composer' | 'api' | 'scheduled'", change: 'changed' },
      ],
      tests: [
        { path: 'tests/services/scheduled.test.ts', covers: 'create, the send-time bounds, cancel by its author only' },
        { path: 'tests/workers/send-worker.test.ts', covers: 'a due message is sent once with two workers claiming at the same time' },
        { path: 'tests/api/scheduled.test.ts', covers: 'the endpoints refuse a non-member' },
        { path: 'tests/db/migrations.test.ts', covers: 'm3 moves pending drafts and keeps sent messages' },
      ],
    },
    decisions: [
      {
        id: 'd1',
        question: 'A message whose time passed while the worker was down: send it late, or not at all?',
        anchor: 'field:ScheduledMessage.sendAt',
        options: [
          { id: 'o1', label: 'Send it late', detail: 'At the next tick, however late.' },
          {
            id: 'o2',
            label: 'Send it if under an hour late',
            detail: 'Older ones become failed and the author is told.',
            effect: 'claimDue takes a lower bound; b2 gains a notify call.',
          },
          { id: 'o3', label: 'Never send it late', effect: 'Every missed one becomes failed; b2 gains a notify call.' },
        ],
        default: 'o2',
        why: 'An hour late still reads as meant; a day late may not.',
      },
      {
        id: 'd2',
        question: 'How far ahead may a message be scheduled?',
        anchor: 'call:b1/c4',
        options: [
          { id: 'o1', label: '30 days' },
          { id: 'o2', label: 'One year' },
          { id: 'o3', label: 'No limit', effect: 'validateSendAt only refuses the past.' },
        ],
        default: 'o1',
        why: 'Keeps the due index small and matches what the design shows.',
      },
      {
        id: 'd3',
        question: 'What happens to the pending send-later drafts?',
        options: [
          { id: 'o1', label: 'Move them into scheduled sends (m3)' },
          { id: 'o2', label: 'Send them all now, then drop the column', effect: 'm3 sends instead of copying; no rows move.' },
        ],
        default: 'o1',
      },
    ],
    risks: [
      {
        id: 'x1',
        text: 'Two workers could send the same message twice.',
        mitigation: "claimDue flips status to 'sending' in the statement that locks the rows (SKIP LOCKED); b2's test runs two workers.",
      },
      {
        id: 'x2',
        text: 'Dropping send_after loses the pending drafts if their copy fails.',
        mitigation: 'm3 copies and drops in one transaction, and the migration test checks the counts.',
      },
    ],
  };
}

/** The format in plain text, for an agent writing a plan: `dirigent plan schema` prints it before the example. */
export function planFormatHelp(): string {
  const L = PLAN_LIMITS;
  return `The plan format, version 1

A plan is one JSON document: what you will change, for the user to review before you edit
anything. Derive it from the code. The data model comes first (as it is, and as it will be),
then the code you will add, then the decisions you want the user to make. Submit it with
\`dirigent plan submit <file>\` (write the file outside the session's folders) and wait.
Unknown keys are dropped. Every key below is required unless marked optional (?); an
omitted list is an empty one.

Top level
  version      1
  title        3 to 9 words (at most ${L.title} characters)
  intent       what was asked and how you will do it
  dataModel?   the entities, relations and migration steps the change touches
  code         what you will build: behaviours (at least one), contracts, tests
  decisions?   the forks the user decides, each with your default
  risks?       what could go wrong, and what prevents it

intent
  ask           the user's own words
  approach      one paragraph: what you will build, and how
  alternatives? [{id, title, whyNot}] approaches you considered and did not take
  outOfScope?   ["…"] what this change will not do
  confidence?   {level: high | medium | low, why}

dataModel.entities[]  every new, changed or removed entity, and the existing ones they relate to
  name         its name in code: no whitespace, '.', ':' or '/'
  change       new | changed | removed | existing (an unchanged neighbour, for context)
  table?, source? ("path:line"), summary?
  fields?      [{name, type, change?, nullable?, key?, default?, was?, note?}]
               change: new | changed | removed (absent: unchanged); key: pk | fk | unique;
               was: the definition before, for a changed field; default as text ("now()")
  indexes?     [{name, fields: [field names], unique?, change?}]
  readBy?, writtenBy?   [{where: "Class.method()", file?: "path:line"}]
dataModel.relations[]  {id, from, to, kind: n-1 | 1-1 | 1-n | n-n, via?, onDelete?, change?, note?}
               from and to are entity names; change as an entity's (absent: existing)
dataModel.migration[]  the steps in the order they run
  {id, title, detail?, sql?, file?, destructive, backfill?, lock?, rollback?}
  destructive  true when it drops or narrows anything that holds data; then give rollback
  backfill     how existing rows get a value; lock: what it locks, and for how long

code.behaviours[]  one per thing a user or another system can observe
  claim        one sentence: what is true once it is built
  calls?       the call tree in order: [{id, depth, mark, text, file?, line?, note?}]
               depth 0 for the first; each call at most one deeper than the one before it;
               mark: new | changed | removed | context (there already, shown for context)
  files?       [{path, change: new | changed | removed}]
code.contracts?  [{id, kind: endpoint | command | event | type | setting, signature,
                   change: new | changed | removed}]
code.tests?      [{path, covers}]

decisions[]  only forks that change what is built; each has your default
  {id, question, anchor?, options: [{id, label, detail?, effect?}], default, why?}
  options      ${L.optionsMin} to ${L.optionsMax}; effect: what changes in the plan if it is chosen
  default      the id of the option you would take; why: your reason
  anchor       the id of the element it changes (below)
risks[]      {id, text, mitigation?}

Element ids: what comments and a decision's anchor point at
  intent                 alternative:<id>
  entity:<Name>          field:<Entity>.<field>         index:<Entity>.<name>
  relation:<id>          step:<id>
  behaviour:<id>         call:<behaviourId>/<callId>
  contract:<id>          decision:<id>                  risk:<id>
An id is letters, digits, '_', '.' and '-' (at most ${L.id} characters), unique within its
kind: call ids within their behaviour, option ids within their decision, field and index
names within their entity. Short ids read best: a1, m1, b1, c1, k1, d1, o1.

Bounds (a plan past them is refused, so it stays reviewable)
  ${kb(L.bytes)} KB of JSON; ${L.entities} entities, ${L.fieldsPerEntity} fields each; ${L.relations} relations; ${L.migrationSteps} migration steps;
  ${L.behaviours} behaviours, ${L.callsPerBehaviour} calls each; ${L.decisions} decisions; ${L.risks} risks; a title of ${L.title} characters;
  names of ${L.name} characters; notes and claims of ${L.text}; the ask, approach, detail and sql of ${L.longText}.

What makes a plan reviewable
  - Include the existing neighbours of every new or changed entity, with the fields that matter.
  - Say every destructive step, its lock and its rollback; a new NOT NULL field on an
    existing table needs a default or a backfill.
  - Calls: from the entry point (an endpoint, a job, a command) down to the data, marking
    what is new or changed; context calls show where the new code hangs.
  - Decisions are for forks the user would want to choose; pick a default for each and say why.
    What you can decide from the code, decide, and say so in the approach.
  - Keep it small: a plan that runs past the bounds is two changes.

Problems are reported with their path (dataModel.entities[2].fields[0].type): fix each and
submit again. The example below is a complete plan.
`;
}

function kb(bytes: number): number {
  return Math.round(bytes / 1024);
}
