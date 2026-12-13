import { describe, expect, it } from 'vitest';
import { examplePlan } from '../../../src/core/plan/plan-example.js';
import { planMarkdown } from '../../../src/core/plan/plan-markdown.js';
import type { Plan, PlanEntity, RelationKind } from '../../../src/core/plan/plan-types.js';

/** The body of the Markdown's Mermaid block. */
function diagram(md: string): string {
  const m = /```mermaid\n([\s\S]*?)\n```/.exec(md);
  expect(m).not.toBeNull();
  return m![1];
}

function withEdit(edit: (p: Plan) => void): Plan {
  const plan = examplePlan();
  edit(plan);
  return plan;
}

function entity(name: string, change: PlanEntity['change'], extra: Partial<PlanEntity> = {}): PlanEntity {
  return { name, change, fields: [{ name: 'id', type: 'uuid', key: 'pk' }], indexes: [], readBy: [], writtenBy: [], ...extra };
}

describe('planMarkdown: the outline', () => {
  it('has the title, then the sections in order', () => {
    const md = planMarkdown(examplePlan());
    expect(md.startsWith('# Scheduled sends from the composer\n')).toBe(true);
    const at = [
      '## Intent',
      '## Data model',
      '```mermaid',
      '### Entity ScheduledMessage (new)',
      '### Migration steps',
      '## Code added',
      '## Decisions',
      '## Risks',
    ].map((h) => md.indexOf(h));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('gives a status and revision line only when asked', () => {
    expect(planMarkdown(examplePlan(), { status: 'approved', rev: 3 })).toContain('**Status:** approved · revision 3');
    expect(planMarkdown(examplePlan())).not.toContain('**Status:**');
  });

  it('gives the intent: the ask quoted, the alternatives, out of scope, confidence', () => {
    const md = planMarkdown(withEdit((p) => (p.intent.ask = 'First line.\nSecond line.')));
    expect(md).toContain('> First line.\n> Second line.');
    expect(md).toContain('- **Delayed jobs in a queue (BullMQ)**: Adds Redis;');
    expect(md).toContain('- A time-zone picker: the browser zone is used');
    expect(md).toContain('**Confidence:** medium.');
  });

  it('says when there is no data-model change, and draws no diagram', () => {
    const md = planMarkdown(withEdit((p) => (p.dataModel = { entities: [], relations: [], migration: [] })));
    expect(md).toContain('## Data model\n\nNo change to the data model.');
    expect(md).not.toContain('erDiagram');
  });
});

describe('planMarkdown: the erDiagram (SC13)', () => {
  it('has every entity and relation of the example, with fields as type and name and their keys', () => {
    const d = diagram(planMarkdown(examplePlan()));
    expect(d.startsWith('erDiagram\n')).toBe(true);
    for (const name of ['ScheduledMessage', 'Message', 'User', 'Channel']) expect(d).toContain(`\n  ${name} {\n`);
    expect(d).toContain('    uuid id PK "new"');
    expect(d).toContain('    uuid userId FK "new"');
    expect(d).toContain('    text displayName\n');
    expect(d).toContain('  ScheduledMessage }o--|| User : "userId (new)"');
    expect(d).toContain('  ScheduledMessage }o--|| Channel : "channelId (new)"');
    expect(d).toContain('  Message ||--|| ScheduledMessage : "scheduledMessageId (new)"');
  });

  it('leaves out a removed entity, a removed field, a removed relation and one to a removed entity', () => {
    const md = planMarkdown(
      withEdit((p) => {
        p.dataModel.entities.push(entity('Draft', 'removed'));
        p.dataModel.relations.push({ id: 'r4', from: 'Draft', to: 'User', kind: 'n-1', via: 'userId' });
        p.dataModel.relations.push({ id: 'r5', from: 'Message', to: 'Channel', kind: 'n-1', via: 'channelId', change: 'removed' });
      }),
    );
    const d = diagram(md);
    expect(d).not.toContain('Draft');
    expect(d).not.toContain('sendAfter');
    expect(d).not.toContain('\n  Message }o--|| Channel');
    // They are still in the text.
    expect(md).toContain('### Entity Draft (removed)');
    expect(md).toContain('| `sendAfter` |');
    expect(md).toContain('- `-` Message → Channel, n-1, via `channelId`');
  });

  it('maps each relation kind to its crow’s feet', () => {
    const kinds: Array<[RelationKind, string]> = [
      ['n-1', '}o--||'],
      ['1-n', '||--o{'],
      ['1-1', '||--||'],
      ['n-n', '}o--o{'],
    ];
    const d = diagram(
      planMarkdown(
        withEdit((p) => {
          p.dataModel.relations = kinds.map(([kind], i) => ({ id: `r${i}`, from: 'User', to: 'Channel', kind, via: `k${i}` }));
        }),
      ),
    );
    kinds.forEach(([, arrow], i) => expect(d).toContain(`  User ${arrow} Channel : "k${i}"`));
  });

  it('cuts names and types down to what Mermaid takes, and quotes labels without their quotes', () => {
    const d = diagram(
      planMarkdown(
        withEdit((p) => {
          p.dataModel.entities.push(
            entity('Order$Line', 'new', {
              fields: [
                { name: 'title', type: 'varchar(200)', change: 'new' },
                { name: '2fa code', type: 'numeric(10, 2)' },
                { name: 'tags', type: 'text[]', key: 'unique' },
              ],
            }),
          );
          p.dataModel.relations.push({ id: 'r9', from: 'Order$Line', to: 'User', kind: 'n-1', via: 'the "owner"\nid' });
        }),
      ),
    );
    expect(d).toContain('  Order_Line {');
    expect(d).toContain('    varchar_200 title "new"');
    expect(d).toContain('    numeric_10_2 _2fa_code');
    expect(d).toContain('    text tags UK');
    expect(d).toContain('  Order_Line }o--|| User : "the owner id"');
    expect(d).not.toContain('$');
  });
});

describe('planMarkdown: entities and steps', () => {
  it('tables a changed entity: nullable, default, key, change, was → now, note', () => {
    const md = planMarkdown(examplePlan());
    expect(md).toContain('| Field | Type | Nullable | Default | Key | Change | Was → now | Note |');
    expect(md).toContain(
      "| `source` | `text check (source in ('composer','api','scheduled'))` | no | `'composer'` |  | changed | " +
        "text check (source in ('composer','api')) not null default 'composer' → " +
        "text check (source in ('composer','api','scheduled')) not null default 'composer' |  |",
    );
    expect(md).toContain('- `+` `ux_messages_scheduled` on scheduledMessageId, unique');
    expect(md).toContain('**Read by**\n\n- `messages.list()` in `src/services/messages.ts:22`');
    expect(md).toContain('Shown for context, unchanged: `User`, `Channel`.');
    // An existing entity gets no table.
    expect(md).not.toContain('### Entity User');
  });

  it('escapes pipes and line breaks in table cells', () => {
    const md = planMarkdown(
      withEdit((p) => {
        p.dataModel.entities[0].fields.push({ name: 'kind', type: "'a' | 'b'", change: 'new', note: 'one | two\nthree' });
      }),
    );
    expect(md).toContain("| `kind` | `'a' \\| 'b'` |  |  |  | new |  | one \\| two<br>three |");
  });

  it('lists the migration steps in order, with destructive, backfill, lock, rollback and the SQL', () => {
    const md = planMarkdown(examplePlan());
    expect(md).toContain('1. **m1: Add scheduled_messages**\n\n   The table, its foreign keys');
    expect(md).toContain('2. **m2: Link messages to their schedule and widen source**');
    expect(md).toContain('3. **m3: Move send-later drafts and drop send_after** · **destructive**');
    expect(md).toContain("   - Backfill: UPDATE messages SET source = 'scheduled'");
    expect(md).toContain('   - Lock: ACCESS EXCLUSIVE on messages for the drop; no table rewrite.');
    expect(md).toContain('   - Rollback: DROP TABLE scheduled_messages;');
    expect(md).toContain(
      '   ```sql\n' +
        '   INSERT INTO scheduled_messages (user_id, channel_id, body, send_at)\n' +
        '     SELECT author_id, channel_id, body, send_after FROM messages',
    );
    expect(md).toContain(
      "   DELETE FROM messages WHERE send_after IS NOT NULL AND status = 'draft';\n   ALTER TABLE messages DROP COLUMN send_after;\n   ```",
    );
    expect(md.indexOf('m1: Add')).toBeLessThan(md.indexOf('m2: Link'));
    expect(md.indexOf('m2: Link')).toBeLessThan(md.indexOf('m3: Move'));
  });

  it('grows code spans and fences past backticks in the text', () => {
    const md = planMarkdown(
      withEdit((p) => {
        p.code.behaviours[0].calls[0].text = 'run `cmd`';
        p.dataModel.migration[0].sql = 'SELECT 1;\n```\nSELECT 2;';
      }),
    );
    expect(md).toContain('`` run `cmd` ``');
    expect(md).toContain('   ````sql\n   SELECT 1;\n   ```\n   SELECT 2;\n   ````');
  });
});

describe('planMarkdown: code, decisions, risks', () => {
  it('draws each call tree as an indented list with its marks, then the files', () => {
    const md = planMarkdown(examplePlan());
    expect(md).toContain(
      '- `+` `POST /api/channels/:id/scheduled` in `src/api/scheduled.ts:12`\n' +
        '  - `·` `requireChannelMember(user, channel)` in `src/api/auth.ts:30`\n' +
        '  - `+` `scheduled.create({ body, sendAt })` in `src/services/scheduled.ts`\n' +
        '    - `+` `validateSendAt(sendAt)` in `src/services/scheduled.ts`: Refuses a time in the past',
    );
    expect(md).toContain('  - `-` `sendLaterDrafts()` in `src/workers/send-worker.ts:61`');
    expect(md).toContain('    - `~` `insertMessage(row)` in `src/services/messages.ts`: Writes scheduled_message_id.');
    expect(md).toContain('**Files**\n\n- `+` `src/api/scheduled.ts`');
    expect(md).toContain('- `~` `src/web/composer/Composer.tsx`');
    expect(md).toContain("- `~` type `MessageSource = 'composer' | 'api' | 'scheduled'`");
    expect(md).toContain('- `tests/workers/send-worker.test.ts`: a due message is sent once');
  });

  it("marks the agent's default and, without answers, says nothing of a choice", () => {
    const md = planMarkdown(examplePlan());
    expect(md).toContain('### Decision d1: A message whose time passed while the worker was down');
    expect(md).toContain("- **o2** Send it if under an hour late *(the agent's default)*: Older ones become failed");
    expect(md).toContain('Why the default: An hour late still reads as meant');
    expect(md).not.toContain('**Chosen:**');
  });

  it('gives each answered decision its choice, says when it differs from the default, and its note', () => {
    const md = planMarkdown(examplePlan(), {
      answers: { d1: { option: 'o1', note: 'Late beats lost.' }, d2: { option: 'o1' } },
    });
    expect(md).toContain('**Chosen:** o1, Send it late, which differs from the default (o2, Send it if under an hour late).');
    expect(md).toContain('**Note:** Late beats lost.');
    expect(md).toContain('**Chosen:** o1, 30 days.');
    expect(md).toContain('### Decision d3: What happens to the pending send-later drafts?');
    expect(md.slice(md.indexOf('### Decision d3'))).toContain('**Chosen:** not answered yet.');
    expect(md.match(/differs from the default/g)).toHaveLength(1);
  });

  it('lists the risks with their mitigations', () => {
    const md = planMarkdown(examplePlan());
    expect(md).toContain('## Risks\n\n- Two workers could send the same message twice.\n  Mitigation: claimDue flips status');
    expect(planMarkdown(withEdit((p) => (p.risks = [])))).toContain('## Risks\n\nNone.');
  });
});
