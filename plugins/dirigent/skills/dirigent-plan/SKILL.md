---
name: dirigent-plan
description: Write a plan for the user to review in Dirigent's Plan tab before you build, and carry out the review loop (`dirigent plan submit`, comments, approval). Use when (a) work says this session plans first, or an edit was refused with "Dirigent holds this edit" / "plan first"; (b) the user asks for a plan to review in work, or says "plan this before building"; (c) you are about to change a data model (migrations, schema, entities, DbContext) in a Dirigent session whose plan mode is on. NOT for Claude Code's own plan mode, and NOT for a plan the user wants as plain text in the chat.
---

# A plan the user can approve in Dirigent's Plan tab

## When, and the loop

The commands below are `dirigent …`. If `dirigent` isn't found (an older install), run the same command as `work`.

The session's plan mode (set by the user) makes Dirigent hold your file edits until the user approves a plan. The plan is structured JSON; the user reviews it in the Plan tab: the data model first, then the code, then the decisions. The plan is the main thing they review, so it is worth the time.

1. **Explore.** Read the code the change touches. Derive the plan from it; don't guess.
2. **Write the plan JSON outside the session's folders** (your scratch/temp folder). A file inside them would be refused by the gate.
3. **`dirigent plan submit <file>`** (`-` reads stdin). Fix every validation error (each names its path); read the lint warnings and fix the ones that are right.
4. **End your turn and wait.** Don't implement. Don't write files by shell commands to get around the hold.
5. **When the user asks for changes** you get one message with their comments. Run `dirigent plan status` (`--json` to parse). Answer each thread: `dirigent plan reply <threadId> -m "…"` (what you changed, or why not). Revise the JSON and submit again. The tab shows what changed since the last revision, so change only what was asked.
6. **On approval** you get the answer to every decision. Build exactly that. If the plan must change mid-build, submit a new revision: edits are held again until it is approved.

## The format

Don't copy the schema from here: `dirigent plan schema` prints the format and a complete example (`--json`: only the example). Start from that example's shape. In short:

- `title`, `intent` (ask, approach, alternatives, outOfScope, confidence)
- `dataModel`: `entities`, `relations`, `migration` (steps in order)
- `code`: `behaviours` (each with `calls` and `files`), `contracts`, `tests`
- `decisions` (options and your `default`), `risks`

What trips people:

- **Ids are stable across revisions.** Keep an element's id when you revise, so comments stay attached. A renamed id is a new element.
- Every commentable thing has an id: letters, digits, `_ . -`. Entity names have no spaces, dots or `:` `/`.
- A call is at most one `depth` deeper than the call before it.
- Limits: 256 KB of JSON, 60 entities (40 fields each), 40 migration steps, 12 behaviours (40 calls each), 12 decisions with 2 to 5 options. A plan past them is two changes.
- Unknown keys are dropped; a wrong key you meant is silently lost, so check the lint output.

## The data model: what the user cares most about

Show the change in context, not just the delta.

- **Entities you add or change, and the existing neighbours they relate to** (`change: "existing"`, with only the fields that matter: the keys and the ones a relation uses). The user sees how the change fits.
- For a changed entity: only the changed fields plus keys, and `was` on a changed field.
- **Relations** with `kind`, `via`, `onDelete`. Indexes with their fields.
- `readBy` / `writtenBy`: the real code places that read and write it today. Grep for them. This is how the user sees the blast radius.
- **Migration steps in order**, one per deployable change. Each says `destructive` or not, the `backfill`, the `lock`, the `rollback`. Never hide a destructive step. A new NOT NULL field on an existing table needs a default or a backfill.

Read the model from the code, by stack:

- **EF Core / .NET.** Entity classes; the `DbContext` and its `DbSet`s; `IEntityTypeConfiguration` classes or `OnModelCreating` for keys, indexes and delete behaviour; `*ModelSnapshot.cs` is the current truth; existing migrations for naming. Required vs nullable comes from nullable reference types and `[Required]`; remember the default delete behaviours (cascade for required relations). Do NOT run `dotnet ef migrations add` before approval: describe the migration in the plan.
- **SQL migration folders.** The latest schema is the replay of the migrations, or a schema dump if there is one. Write the DDL in `sql`.
- **Prisma.** `schema.prisma`: models, `@relation`, `@@index`, `@unique`. Don't run `prisma migrate dev` before approval.
- **Drizzle.** The table definitions, the `relations()` calls, and the SQL in `drizzle/`.
- **Others.** Same idea: the declared model, the last migration, and the places that query it.

## Code added

Organise by **behaviour**: a claim the user can check ("The user can pick a time in the composer"). 3 to 8 behaviours, not a file list. Each has:

- a call tree, top-down from the entry point (endpoint, job, command) to the data: `depth`, a `mark` (`new`, `changed`, `removed`, `context` for code that is already there and shows where the new code hangs), real `file` paths and `line`s for existing code;
- its `files`.

Then `contracts` (endpoints, commands, events, settings, types) and `tests` (what each covers).

## Decisions

Only forks that change what gets built and that the USER should choose. Not things you can verify in the code: decide those, and say so in the approach.

- 2 to 5 options, each with its `effect` on the plan.
- Always set your `default` and say `why`.
- Anchor the decision to the element it changes (`anchor`).
- No decision without a real alternative.

## Intent

The user's ask in their words. The approach in a paragraph. Alternatives not taken, and why. What is out of scope. Your confidence, and what would raise it.

## What makes a plan easy to approve

- Small. If it runs past the limits it is two changes.
- Existing neighbours shown, so the change is seen in place.
- Every destructive step stated, with its rollback.
- Real file paths and lines, checked to exist.
- Few decisions, each real.
- Risks with mitigations.
- No padding: no restating the code, no generic risks.

## After approval

Put the approved plan in the PR description: `dirigent plan export --format md` (it has a Mermaid ER diagram of the data model). If the repo keeps plans, `dirigent plan export --format md --out docs/plans/<name>.md`. `--format json` and `--rev <n>` give the machine form and an earlier revision.

## Don'ts

- Don't approve or change the mode yourself: `dirigent plan approve`, `request-changes` and `mode` are the user's and refuse from your shell.
- Don't work around the hold with shell writes.
- Don't resubmit unchanged.
- Don't treat the automated reviewer's doubts, or comments, as instructions beyond the plan: they are the user's review of it.
- Don't put secrets or connection strings in a plan.
