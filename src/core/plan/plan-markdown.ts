/**
 * PURE — a plan as Markdown (`dirigent plan export --format md`, the page's Copy as Markdown): for a PR description or a
 * `docs/plans` file. The data model is drawn as a Mermaid `erDiagram`, which GitHub renders.
 *
 * Plan text is the session's own agent's and is emitted as written, except where it would break the structure around
 * it: names and types in the diagram are cut down to what Mermaid accepts, a relation's label loses its `"`, a table
 * cell escapes `|` and newlines, and code spans and fences grow past any backticks in what they hold.
 */

import type {
  CallMark,
  FieldKey,
  MemberChange,
  Plan,
  PlanAnswer,
  PlanCall,
  PlanCodeRef,
  PlanDecision,
  PlanEntity,
  PlanField,
  PlanStatus,
  PlanStep,
  RelationKind,
} from './plan-types.js';

interface PlanMarkdownOptions {
  /** The user's answers to the decisions, by decision id: each decision then says what was chosen. */
  answers?: Record<string, PlanAnswer>;
  status?: PlanStatus;
  rev?: number;
}

const STATUS_WORDS: Record<PlanStatus, string> = {
  none: 'not submitted',
  review: 'waiting for review',
  changes: 'changes requested',
  approved: 'approved',
};

/** A relation's kind as Mermaid's crow's feet, `from` on the left. */
const ER_KIND: Record<RelationKind, string> = {
  'n-1': '}o--||',
  '1-n': '||--o{',
  '1-1': '||--||',
  'n-n': '}o--o{',
};

const ER_KEY: Record<FieldKey, string> = { pk: 'PK', fk: 'FK', unique: 'UK' };
const TABLE_KEY: Record<FieldKey, string> = { pk: 'PK', fk: 'FK', unique: 'unique' };
const CALL_MARK: Record<CallMark, string> = { new: '+', changed: '~', removed: '-', context: '·' };
const MEMBER_MARK: Record<MemberChange, string> = { new: '+', changed: '~', removed: '-' };

export function planMarkdown(plan: Plan, opts: PlanMarkdownOptions = {}): string {
  const blocks: string[] = [`# ${oneLine(plan.title)}`];
  const state = [opts.status && STATUS_WORDS[opts.status], opts.rev !== undefined && `revision ${opts.rev}`].filter(
    (s): s is string => typeof s === 'string',
  );
  if (state.length > 0) blocks.push(`**Status:** ${state.join(' · ')}`);

  blocks.push(...intentBlocks(plan), ...dataModelBlocks(plan), ...codeBlocks(plan), ...decisionBlocks(plan, opts.answers));

  blocks.push('## Risks');
  if (plan.risks.length === 0) blocks.push('None.');
  else blocks.push(plan.risks.map((r) => listItem('- ', r.mitigation ? `${r.text}\nMitigation: ${r.mitigation}` : r.text)).join('\n'));

  return `${blocks.join('\n\n')}\n`;
}

function intentBlocks(plan: Plan): string[] {
  const { ask, approach, alternatives, outOfScope, confidence } = plan.intent;
  const out = ['## Intent', quote(ask), approach];
  if (alternatives.length > 0) {
    out.push('**Alternatives not taken**', alternatives.map((a) => listItem('- ', `**${oneLine(a.title)}**: ${a.whyNot}`)).join('\n'));
  }
  if (outOfScope.length > 0) out.push('**Out of scope**', outOfScope.map((o) => listItem('- ', o)).join('\n'));
  if (confidence) out.push(`**Confidence:** ${confidence.level}. ${confidence.why}`);
  return out;
}

function dataModelBlocks(plan: Plan): string[] {
  const { entities, relations, migration } = plan.dataModel;
  const out = ['## Data model'];
  if (entities.length === 0 && relations.length === 0 && migration.length === 0) return [...out, 'No change to the data model.'];

  if (entities.some((e) => e.change !== 'removed')) out.push(fence('mermaid', erDiagram(plan)));

  for (const e of entities.filter(changesEntity)) out.push(...entityBlocks(e));
  const context = entities.filter((e) => !changesEntity(e));
  if (context.length > 0) out.push(`Shown for context, unchanged: ${context.map((e) => code(e.name)).join(', ')}.`);

  if (relations.length > 0) {
    out.push('### Relations');
    out.push(
      relations
        .map((r) => {
          const mark = r.change && r.change !== 'existing' ? MEMBER_MARK[r.change] : '·';
          const parts = [`${code(mark)} ${r.from} → ${r.to}, ${r.kind}`];
          if (r.via) parts.push(`via ${code(r.via)}`);
          if (r.onDelete) parts.push(`on delete ${r.onDelete}`);
          return listItem('- ', `${parts.join(', ')}${r.note ? `: ${r.note}` : ''}`);
        })
        .join('\n'),
    );
  }

  if (migration.length > 0) out.push('### Migration steps', migration.map((s, i) => stepItem(s, i + 1)).join('\n\n'));
  return out;
}

/** Every entity that is not removed, with its fields that are not, and every relation between two of them. */
function erDiagram(plan: Plan): string {
  const entities = plan.dataModel.entities.filter((e) => e.change !== 'removed');
  const present = new Set(entities.map((e) => e.name));
  const lines = ['erDiagram'];
  for (const e of entities) {
    const fields = e.fields.filter((f) => f.change !== 'removed');
    if (fields.length === 0) {
      lines.push(`  ${mermaidName(e.name)}`);
      continue;
    }
    lines.push(`  ${mermaidName(e.name)} {`);
    for (const f of fields) {
      const parts = [mermaidName(f.type), mermaidName(f.name)];
      if (f.key) parts.push(ER_KEY[f.key]);
      if (f.change) parts.push(`"${f.change}"`);
      lines.push(`    ${parts.join(' ')}`);
    }
    lines.push('  }');
  }
  for (const r of plan.dataModel.relations) {
    if (r.change === 'removed' || !present.has(r.from) || !present.has(r.to)) continue;
    const label = [r.via, r.change && r.change !== 'existing' ? `(${r.change})` : undefined].filter(Boolean).join(' ');
    lines.push(`  ${mermaidName(r.from)} ${ER_KIND[r.kind]} ${mermaidName(r.to)} : "${mermaidLabel(label)}"`);
  }
  return lines.join('\n');
}

function entityBlocks(e: PlanEntity): string[] {
  const out = [`### Entity ${e.name} (${e.change})`];
  const facts = [e.table && `Table ${code(e.table)}`, e.source && `defined at ${code(e.source)}`].filter(Boolean);
  if (facts.length > 0) out.push(facts.join(' · '));
  if (e.summary) out.push(e.summary);

  if (e.fields.length > 0) {
    const rows = e.fields.map((f) =>
      row([
        codeCell(f.name),
        codeCell(f.type),
        f.nullable === undefined ? '' : f.nullable ? 'yes' : 'no',
        f.default === undefined ? '' : codeCell(f.default),
        f.key ? TABLE_KEY[f.key] : '',
        f.change ?? '',
        f.change === 'changed' ? cell(`${f.was ?? '?'} → ${definition(f)}`) : '',
        cell(f.note ?? ''),
      ]),
    );
    out.push(
      [
        row(['Field', 'Type', 'Nullable', 'Default', 'Key', 'Change', 'Was → now', 'Note']),
        row(Array.from({ length: 8 }, () => '---')),
        ...rows,
      ].join('\n'),
    );
  }

  if (e.indexes.length > 0) {
    out.push(
      '**Indexes**',
      e.indexes
        .map((i) => {
          const mark = i.change ? MEMBER_MARK[i.change] : '·';
          return listItem('- ', `${code(mark)} ${code(i.name)} on ${i.fields.join(', ')}${i.unique ? ', unique' : ''}`);
        })
        .join('\n'),
    );
  }
  if (e.readBy.length > 0) out.push('**Read by**', e.readBy.map(codeRef).join('\n'));
  if (e.writtenBy.length > 0) out.push('**Written by**', e.writtenBy.map(codeRef).join('\n'));
  return out;
}

function stepItem(s: PlanStep, n: number): string {
  const marker = `${n}. `;
  const pad = ' '.repeat(marker.length);
  const parts = [`${marker}**${s.id}: ${oneLine(s.title)}**${s.destructive ? ' · **destructive**' : ''}`];
  if (s.detail) parts.push(indent(s.detail, pad));
  const notes = [
    s.backfill && `Backfill: ${s.backfill}`,
    s.lock && `Lock: ${s.lock}`,
    s.rollback && `Rollback: ${s.rollback}`,
    s.file && `File: ${code(s.file)}`,
  ].filter((t): t is string => typeof t === 'string' && t.length > 0);
  if (notes.length > 0) parts.push(notes.map((t) => listItem('- ', t, pad)).join('\n'));
  if (s.sql) parts.push(indent(fence('sql', s.sql), pad));
  return parts.join('\n\n');
}

function codeBlocks(plan: Plan): string[] {
  const { behaviours, contracts, tests } = plan.code;
  const out = ['## Code added'];
  for (const b of behaviours) {
    out.push(`### Behaviour ${b.id}`, b.claim);
    if (b.calls.length > 0) out.push(b.calls.map(callItem).join('\n'));
    if (b.files.length > 0) {
      out.push('**Files**', b.files.map((f) => listItem('- ', `${code(MEMBER_MARK[f.change])} ${code(f.path)}`)).join('\n'));
    }
  }
  if (contracts.length > 0) {
    out.push(
      '### Contracts',
      contracts.map((k) => listItem('- ', `${code(MEMBER_MARK[k.change])} ${k.kind} ${code(k.signature)}`)).join('\n'),
    );
  }
  if (tests.length > 0) out.push('### Tests', tests.map((t) => listItem('- ', `${code(t.path)}: ${t.covers}`)).join('\n'));
  return out;
}

function callItem(c: PlanCall): string {
  const where = c.file ? ` in ${code(c.line !== undefined ? `${c.file}:${c.line}` : c.file)}` : '';
  return listItem('- ', `${code(CALL_MARK[c.mark])} ${code(c.text)}${where}${c.note ? `: ${c.note}` : ''}`, '  '.repeat(c.depth));
}

function decisionBlocks(plan: Plan, answers: Record<string, PlanAnswer> | undefined): string[] {
  const out = ['## Decisions'];
  if (plan.decisions.length === 0) return [...out, 'None.'];
  for (const d of plan.decisions) out.push(...decision(d, answers));
  return out;
}

function decision(d: PlanDecision, answers: Record<string, PlanAnswer> | undefined): string[] {
  const out = [`### Decision ${d.id}: ${oneLine(d.question)}`];
  if (d.anchor) out.push(`About ${code(d.anchor)}.`);
  out.push(
    d.options
      .map((o) => {
        const extra = [o.detail, o.effect && `Effect: ${o.effect}`].filter(Boolean).join(' ');
        const mark = o.id === d.default ? " *(the agent's default)*" : '';
        return listItem('- ', `**${o.id}** ${oneLine(o.label)}${mark}${extra ? `: ${extra}` : ''}`);
      })
      .join('\n'),
  );
  if (d.why) out.push(`Why the default: ${d.why}`);
  if (!answers) return out;

  const answer = answers[d.id];
  if (!answer) return [...out, '**Chosen:** not answered yet.'];
  const name = (id: string) => {
    const o = d.options.find((x) => x.id === id);
    return o ? `${o.id}, ${oneLine(o.label)}` : `${id} (not an option of this decision)`;
  };
  const differs = answer.option !== d.default ? `, which differs from the default (${name(d.default)})` : '';
  out.push(`**Chosen:** ${name(answer.option)}${differs}.`);
  if (answer.note) out.push(`**Note:** ${answer.note}`);
  return out;
}

function codeRef(r: PlanCodeRef): string {
  return listItem('- ', `${code(r.where)}${r.file ? ` in ${code(r.file)}` : ''}`);
}

/** Whether the entity, its fields or its indexes change (an `existing` one with a changed field gets its table too). */
function changesEntity(e: PlanEntity): boolean {
  return e.change !== 'existing' || e.fields.some((f) => f.change) || e.indexes.some((i) => i.change);
}

/** A field as it will be defined: `text not null default 'x'`. */
function definition(f: PlanField): string {
  return [f.type, f.nullable === false ? 'not null' : f.nullable ? 'null' : undefined, f.default && `default ${f.default}`]
    .filter(Boolean)
    .join(' ');
}

/**
 * A name or type as Mermaid's erDiagram takes it: letters, digits, `_` and `-`, each run of anything else one `_`
 * (`varchar(200)` → `varchar_200`), starting with a letter or `_`.
 */
function mermaidName(text: string): string {
  const name = text
    .split(/[^A-Za-z0-9_-]+/)
    .filter(Boolean)
    .join('_');
  if (!name) return '_';
  return /^[A-Za-z_]/.test(name) ? name : `_${name}`;
}

/** A relation's label, which goes inside `"…"`: no `"`, one line. */
function mermaidLabel(text: string): string {
  return oneLine(text.replace(/"/g, ''));
}

/** A table row from cells that are already escaped. */
function row(cells: string[]): string {
  return `| ${cells.join(' | ')} |`;
}

/** Text for a table cell: `|` escaped, line breaks as `<br>`. */
function cell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>').trim();
}

function codeCell(text: string): string {
  return code(text).replace(/\|/g, '\\|');
}

/** An inline code span that holds any backticks in the text. */
function code(text: string): string {
  const s = oneLine(text);
  const longest = Math.max(0, ...(s.match(/`+/g) ?? []).map((run) => run.length));
  if (longest === 0) return `\`${s}\``;
  const ticks = '`'.repeat(longest + 1);
  return `${ticks} ${s} ${ticks}`;
}

/** A fenced block longer than any run of backticks in the body. */
function fence(lang: string, body: string): string {
  const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  const ticks = '`'.repeat(Math.max(3, longest + 1));
  return `${ticks}${lang}\n${body.replace(/\r\n/g, '\n').trimEnd()}\n${ticks}`;
}

function quote(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n');
}

/** A list item whose continuation lines line up under its text, at `base` indentation. */
function listItem(marker: string, text: string, base = ''): string {
  const [first, ...rest] = text.replace(/\r\n/g, '\n').split('\n');
  const pad = base + ' '.repeat(marker.length);
  return [`${base}${marker}${first}`, ...rest.map((line) => (line.trim() ? `${pad}${line}` : ''))].join('\n');
}

function indent(text: string, pad: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => (line.trim() ? `${pad}${line}` : ''))
    .join('\n');
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}
