# The artisign Design Workflow — Tutorial

This tutorial walks through designing a small product with artisign the way
the tool wants to be used: design-system-first, refs everywhere, reviewed after
every step. It is the long-form companion to the compact
[Agent Guide](./agent-guide.md), which agents load on demand via the
`get_guide` tool. **The Agent Guide is normative** — where the two differ, the
Agent Guide wins; this tutorial explains and demonstrates, it does not add
rules.

Who this is for:

- **Humans** setting up artisign for their agents and wanting to understand
  the intended workflow before writing prompts or skills.
- **Skill authors** who want to distill project-specific instructions for their
  design agents — copy freely, this document is meant to be quarried.
- **Agents** with room to spare that want the reasoning behind the rules.

Throughout we design a fictional note-taking app, *Notely*, with three screens:
a note list, a note editor, and settings. Section 8 (use cases) uses its own
small example, a library app called *Shelf*.

---

## Setup

```bash
npm install -g artisign
artisign
```

Then ask your AI tool to create or open a project — *"Create an artisign project
in ~/work/acme"*. The first `artisign` run offers to connect your AI tool; update
later with `artisign update`. Install details, troubleshooting and manual MCP
setup are in the [README](../README.md#install).

---

## 1. Why design-system-first

artisign stores screens as augmented HTML in plain files. Nothing stops you
from writing three screens of raw HTML with inline styles — they will render
fine. But you would be using a fraction of the tool, and the most expensive
fraction at that.

The tool's leverage lives in the design system:

- **Consistency is structural, not disciplinary.** When every button is
  `class="$btn-primary"` and every gap is `$spacing.md`, screens cannot drift
  apart. When values are inline, consistency depends on every future edit
  remembering every past decision — which no agent (or human) does reliably.
- **Change propagates.** Rebranding *Notely* from blue to green is one
  `set_tokens` call touching one file. With inline values it is a find-and-
  replace across every screen, with all the misses that implies.
- **Smaller contexts suffice.** An agent that reads a design-system summary and
  composes refs needs far fewer tokens than one that re-derives visual
  decisions per screen. This is what makes it practical to run design tasks on
  smaller, cheaper models: the system carries the design intelligence, the
  agent assembles.

The rest of this tutorial is that principle applied in order.

---

## 2. Phase 0 — Know before you design

Every session, before any write. Start with `list_projects` — every tool below
takes the `project` it returns (a name, or an absolute path); a brand-new
project starts with `init_project`, whose `dir` you ask the user for:

```text
get_project                 → screens, counts, design-system pointer (summary)
get_design_system           → all tokens, components + variants, patterns
list_comments (open)        → what the human asked for since last time
```

This trio is cheap by design (tiered reads, summaries by default) and
non-negotiable: you cannot reuse a component you have not seen, and you should
not design past an open comment that changes the brief.

Resist the urge to read every screen "for context." Screens are loaded lazily:
`get_screen` in `summary` first, `tree`/`full` plus a `fields` selection only
for the part you are about to touch. For cross-screen questions — "which
screens use `$color.accent`?" — use `find_nodes`; it exists precisely so you
never have to trawl screens manually.

---

## 3. Phase 1 — Tokens

*Notely* starts empty, so we start with tokens — not because ceremony demands
it, but because every later step references them.

A good starter set is small and role-named:

```jsonc
// set_tokens, mode: "patch"
{
  "color": {
    "bg": "#FAFAF7", "surface": "#FFFFFF", "text": "#1A1A18",
    "text-muted": "#6B6B66", "primary": "#3B6B4F", "border": "#E4E4DE",
    "danger": "#B4423A"
  },
  "spacing": { "xs": "4px", "sm": "8px", "md": "16px", "lg": "24px", "xl": "40px" },
  "radius":  { "sm": "6px", "md": "10px" },
  "type": {
    "family": "'Inter', system-ui, sans-serif",
    "size-sm": "13px", "size-md": "15px", "size-lg": "20px", "size-xl": "28px"
  },
  "shadow": { "card": "0 1px 3px rgba(26,26,24,0.08)" }
}
```

`mode` is required: `"patch"` merges into the existing tokens, `"replace"`
rewrites `tokens.json` wholesale.

Settle the screen frame here too. A screen renders at its root's declared
`width`/`height`; without one it falls back to 390×844, a phone. *Notely*
is a phone app, so the default fits — a desktop product would add
`"size": { "viewport_w": "1440px", "viewport_h": "900px" }` and put
`width: $size.viewport_w; height: $size.viewport_h` on every screen root.
`get_project` at `view: "tree"` shows each screen's `viewport`, with
`declared: false` wherever the default is in effect.

Guidelines that pay off later:

- **Name by role, not appearance.** `color.primary`, not `color.green`. When
  the rebrand comes, `color.green: #B45309` is nonsense; `color.primary`
  just changes.
- **Fewer, firmer tokens.** A dozen tokens you actually use beat fifty
  speculative ones. Add tokens when a real screen needs them (see promotion,
  §6) — don't stockpile.
- **Scales, not values.** Spacing as a scale (`xs`–`xl`) keeps rhythm
  consistent; ad-hoc `18px` values are how layouts fall out of step.

---

## 4. Phase 2 — Base components

Next, the pieces every screen will need. For *Notely*: a button, a list row, a
card. Components are written with `write_html` using `kind: "component"` — a
default-variant root plus optional `<template data-variant>` siblings:

```html
<!-- write_html kind:"component", mode:"create", screen: "btn-primary" -->
<button style="background: $color.primary; color: $color.surface;
               padding: $spacing.sm $spacing.md; border-radius: $radius.sm;
               font: 500 $type.size-md $type.family; border: none">
  <span data-slot="label">Label</span>
</button>
<template data-variant="hover">
  <button style="background: mix($color.primary, $color.text, 0.15);
                 color: $color.surface;
                 padding: $spacing.sm $spacing.md; border-radius: $radius.sm;
                 font: 500 $type.size-md $type.family; border: none">
    <span data-slot="label">Label</span>
  </button>
</template>
<template data-variant="disabled">
  <button style="background: alpha($color.primary, 0.4);
                 color: $color.surface;
                 padding: $spacing.sm $spacing.md; border-radius: $radius.sm;
                 font: 500 $type.size-md $type.family; border: none">
    <span data-slot="label">Label</span>
  </button>
</template>
```

**Each variant is standalone, not a patch on the default.** The renderer picks
exactly one variant and renders only that markup — it does not merge the
default underneath. A variant that declares only the one property it changes
renders as a button without padding, font or radius, and a variant that omits
`data-slot="label"` swallows the instance's content, because there is no slot
left to put it in. Repeat the full markup in every variant and change what
differs. The component name is the `screen` parameter of `write_html`; there
is no `name` parameter.

Note what just happened: **the component itself is made of token refs.** The
system is self-referential all the way down — restyle the tokens and the
components follow, restyle the components and the screens follow.

Two rules of thumb:

- **Variants over siblings.** A hover state, a disabled state, a compact size —
  these are `data-variant`s of one component, not `btn-primary-2`. Sibling
  near-duplicates are the design-system equivalent of copy-paste code.
- **Slots for content.** `data-slot="label"` marks where instances inject
  content. Everything else in the component is structure the instance should
  not repeat.
- **Never style the `data-slot` element itself.** An instance fills a slot by
  replacing that element wholesale, so any `style`/`class` on it in the
  definition is silently discarded. Style a wrapper around the slot instead —
  `write_html` warns if a definition does this anyway. An `<img>` slot is not
  an exception: a wrapper around it carries the frame (`max-width`,
  `overflow`, `border-radius`), and each instance's own `<img>` carries its
  own sizing (`width`, `height`, `display`) — see `docs/agent-guide.md` for
  the worked example.

Review a component twice. On its own: give the variant's root an explicit `id`
(the example above has none — add one, say `id="btn"`), then call
`get_screenshot` with only `node: "component:btn-primary#hover.btn"`. The
variant is picked inside the ref, not by the `variant` input, which belongs to
mockups — leave `screen`, `mockup`, `variant` and `width` out. The capture
clips to the node you name, so name the root to see the whole variant. A
pattern works the same way, as `pattern:<name>.<node-id>`. In context: place
it on the screen that needs it, screenshot that screen (or clip to the instance
node) and look. Red outlines mean an unresolved ref — a typo'd token name,
usually. Fix before moving on.

---

## 5. Phase 3 — Screens as assemblies

Now screens, and here the payoff shows. The note list:

```html
<!-- write_html screen: notes -->
<main id="notes-root" style="background: $color.bg; min-height: 100vh;
                             padding: $spacing.lg">
  <header id="notes-header" style="display: flex; justify-content: space-between;
                                   margin-bottom: $spacing.lg">
    <h1 style="font: 600 $type.size-xl $type.family; color: $color.text">Notes</h1>
    <button id="btn-new-note" class="$btn-primary" data-flow-target="editor">
      <span data-slot="label">New note</span>
    </button>
  </header>
  <ul id="notes-list" style="display: flex; flex-direction: column;
                             gap: $spacing.sm">
    <li id="note-row-1" class="$note-row" data-flow-target="editor"></li>
    <li id="note-row-2" class="$note-row" data-variant="pinned"></li>
  </ul>
</main>
```

Read that screen again: **there is not a single raw color or size in it** apart
from layout mechanics (`flex`, `100vh`). Everything visual is a ref. That is
what "screens are assemblies" means, and it is the state every screen should
end in.

Also note the two `data-flow-target`s. Flows are wired *while designing*, not
documented afterwards — the "New note" button navigating to the editor is part
of the design, stored as data, visible in the preview's flow mode, and readable
by any agent via `get_screen`. Later edits to routing go through `set_flow`
without touching HTML.

After the write: `get_screenshot notes`. For a follow-up tweak to one element,
screenshot just that node (`node` parameter) — clipped captures cost a fraction
of full-screen vision tokens. And for measurable questions — "is the header
gap really 24px?" — skip vision entirely and use `inspect_node`, which returns
computed geometry and styles as text.

Then iterate with the cheapest write that does the job:

| Change | Tool |
|---|---|
| Swap which token/component/variant a node points at | `update_refs` (cheapest — no HTML parse) |
| Local structural edit (add a row, change a label) | `patch_html` |
| New screen or full structural overhaul | `write_html` |

One write, one look. Chaining five writes before the first screenshot is how
small errors compound into a broken screen you then debug expensively.

### States, overlays and steps are variants

The empty, error and loading states of `notes`, the "delete note" sheet, the
second page of an onboarding — each is a normal screen, written like the one
above. What makes it a *variant* is one `set_meta` call declaring its parent:

```
set_meta {target: {kind: "screen", screen: "notes-empty"},
          variant_of: "notes", variant_kind: "state"}
```

`variant_kind` is `state` (same view, another condition), `overlay` (layered
over the parent: sheet, modal, menu) or `step` (a stage in a sequence that
starts at the parent). A different destination is a new main screen, not a
variant. `variant_of: null` turns it back into one.

What the human sees: the sidebar nests the variants under `notes` with a kind
icon, the screen view shows a breadcrumb and a variant tree map, the Board
folds the family into one cluster that expands on click, and `Compare` in the
screen view lays `notes` and its variants side by side with a diff overlay.
Compare matches nodes by authored `id`, so keep the ids of structural nodes
(`card-list`, `empty-state`) identical across a family. Deleting `notes` later
fails with `has_variants` until its variants are gone or `cascade: true` is
passed.

---

## 6. Exploration and promotion — how new design enters the system

Design-system-first does not mean no exploration. For a genuinely new direction
— say *Notely* gets a visual redesign concept — sketching directly in a screen
with inline values is allowed and often the honest way to find a design.

The contract is what happens *next*:

1. **Explore in one screen.** Inline values, fast iteration, screenshot loop.
   This screen is a draft; treat it that way.
2. **Promote what repeats.** The moment a value or element pattern occurs a
   second time, lift it: `promote_to_system` creates the token / component /
   pattern. For tokens and components it *also rewrites the existing
   occurrences to refs*; a promoted pattern only gets its file, since patterns
   have no instance mechanism. The second occurrence is the trigger — do not
   wait for the third.
3. **Sweep the draft.** After promoting, the exploration screen itself must end
   ref-clean: remaining inline values are either promoted or replaced via
   `update_refs` / `patch_html`.
4. **From screen two on: refs only.** An inline value on the second screen of a
   direction is a bug, not a style choice. If the system lacks what you need,
   that is a system gap — add the token or component first, then reference it.

Promotion is also how you name well: at promotion time you know the *role* the
value plays ("this orange is our accent"), which you did not know when you
first typed the hex. Name it for the role.

**When the question is which direction, not just one draft.** The single-draft
flow above assumes you already know roughly where you're headed. When you
genuinely don't — several interaction models for one screen, or a handful of
early directions before any design system exists — reach for a mockup
instead of a screen. `write_mockup` writes each option as its own variant
(raw HTML, no refs, no drift warnings; a mockup lives entirely outside the
ref model), `get_screenshot {mockup, variant}` reviews each one, and
`write_mockup mode: "replace"` revises a variant the same way you'd iterate
on a draft screen. Once a direction wins, `promote_mockup` copies that one
variant into a real screen via the normal `write_html` path, leaving the
mockup itself on disk as exploration history (`delete_entity` it once you no
longer need it) — from there, steps 2–4 above apply exactly as they would to
any other screen: the promoted screen is still a draft until its repeated
values are promoted and swept.

---

## 7. Comments, metadata, and handoff

artisign is a two-party loop: agents design, the human reviews in the
browser and comments on specific nodes.

If the human turns on **Follow mode** (the Agent bar's switch, off by default),
every tool call you make drives their view live: the preview switches to
whatever screen/mockup you touch and briefly outlines the affected nodes. Nothing to do differently on your side — it's
a read of the same MCP traffic you're already producing, not another
channel to write to.

- **Start of session:** `list_comments` (`status: "open"`). Comments anchor to
  node ids — which is why ids must stay stable across writes. Regenerating ids
  orphans the conversation attached to them.
- **Close the loop:** address the comment, `reply_comment` with what you did,
  resolve it. An addressed-but-unanswered comment looks identical to an
  ignored one from the human's side.

The second audience is other agents — usually a coding agent implementing the
design later. Your handoff channel is `set_meta`:

| Target | Field | What to write |
|---|---|---|
| component / pattern | `usage` | When to use it, when not to, slot expectations ("Primary action, max one per screen") |
| design system | `idea`, `decisions` | The design direction and settled choices, so they are not relitigated |
| screen | `notes`, `tags`, `variant_of`, `variant_kind` | What a screenshot cannot carry: states, empty/error cases, content rules; and which screen this one is a variant of |
| mockup | `tags`, `title`, `description` | Makes an exploration findable via `get_project {tags: [...]}` before it is promoted |
| tag | `notes` | A spec spanning several screens, set once (`target: {kind: "tag", tag}`) instead of duplicated into every tagged screen's own notes; surfaced back as `tag_notes` on `get_project`/`get_screen` |

Every `notes`/`idea`/`decisions`/`usage` body — including a tag's own `notes`
— renders as Markdown in the preview.

Write metadata **when the decision is fresh**. A cleanup pass at the end
reliably produces vague metadata, because the reasoning is gone.

---

## 8. Use cases and the world they play in (optional)

Screens say what the product looks like. Use cases say what it must do, for
whom, with which data. They are optional: a project without a `usecases/`
folder is unaffected, and nothing is created until the first use-case write (`set_use_cases`,
`generate_personas` or an edit in the preview).
The normative rules are in the Agent Guide (section "Use cases"); this section
shows the idea with a small library app, *Shelf*.

**Start with who.** Define a dimension (`membership`: `student`, `staff`), then
personas with traits (`member-ana`, a student; `staff-lee`). A missing trait
means "any value".

**Add the world only when the situation matters.** Say a loan depends on the
member, the copy and the branch library. Then:

- a *main entity* is a thing with identity that relates to a persona or another
  entity: the book copy `copy-0042`. A value without identity (the number of
  open loans) is a *property state*, not an entity;
- a *relationship type* names how two participants relate (`member-of`,
  `held-by`);
- a *constellation* is one fixed starting world: Ana, the copy and the branch,
  joined by relationships that hold before the case starts,
  `member-ana member-of north-branch` and `copy-0042 held-by north-branch`.
  A `borrows` relationship would be the result of the case, not part of its
  start.
  Relationships exist only inside a constellation.

**Write the case.** "Borrow a book" has a `trigger` (Ana scans the copy at the
kiosk: an action of a persona with `via: "kiosk"`; or a state or a point in
time such as a due date (`at`), never both), a starting `state`
(`copy-0042.status = "available"`) and the main flow. Where the flow forks, add
a **branch**. The loan limit is a state any member can meet, so it is a branch
without `from` (it forks before the first step) with the condition
`member-ana.open-loans` at least 5 (`gte`), and no fixed starting value that
contradicts it. The system explains the limit, then the case ends with that
outcome (or `rejoin` continues the main flow at a later step). Branches do not
nest: `from` and `rejoin` name main-flow steps, and a deeper alternative is a
second branch with a narrower condition.

**Which mechanism for which difference?**

| The difference is ... | Write it as |
|---|---|
| a different goal | a separate use case |
| a different actor or world (persona or constellation traits) | a variant |
| a different path given a state (data, a result, time, connectivity) | a branch |
| a starting state that a dimension value causes (staff have more loan slots) | a variant `state` under that `when` |
| a starting state any persona of the case can meet (the catalogue is empty) | a branch without `from` |
| an outside reason to start | the `trigger` |

If you can name the dimension value that causes a starting state, it is a
variant; if any persona of the case can meet it, it is a branch.

**Map and hand off.** Map steps to screens and elements with `step.target`
(give the node an authored id first), then a coding agent reads one call,
`get_use_case`, and gets the case, its personas and data, the mapped screens
and, for a case with a world, its entities, constellations and relationship
types. artisign stores and shows states and conditions; it never evaluates
them. Problems in the world (an unknown participant, an entity used as an
actor, a participant outside the case's constellations) are warnings and never
block a write. In the preview, the **Use Cases** tab has read views for the
world and editors for it.

### Reading circles

What happens to a reading circle after Ana saves it? Try this in an empty
project called `reading-circles`. The calls show what your agent sends.
The answers show just the fields to watch.

**Write the first case.** Ana organises a circle called Owls at the North
branch. The branch is the input. The circle is the output. The step says
that it reads the branch and creates the circle.

```text
set_use_cases {project: "reading-circles",
  personas: [{id: "organiser", name: "Ana"}],
  use_cases: [{id: "create-circle", title: "Create a reading circle",
    personas: ["organiser"],
    inputs: [{object: "branch", example: {name: "North"}}],
    outputs: [{object: "circle", example: {name: "Owls"}}],
    steps: [{id: "save", actor: "organiser", action: "Save Owls at North",
      data: [{object: "branch"}, {object: "circle", after: {name: "Owls"}}]}]}]}

{"findings": {"introduced": [
  {"id": "lifecycle.data_object.never_created|data_object:branch", "severity": "hint"},
  {"id": "lifecycle.data_object.never_read|data_object:circle", "severity": "hint"}
], "open": 2}}
```

Open **Analysis** in the preview and choose **Findings**. A finding is
something in the plan worth checking. Start with the circle. We can save
Owls, but nobody ever uses it. What does Ana want to do next?

**Give the circle a first session.** Ana opens Owls and sets a date.
Now the output of one case is the input of the next.

```text
set_use_cases {project: "reading-circles",
  use_cases: [{id: "plan-session", title: "Plan the first session",
    personas: ["organiser"],
    inputs: [{object: "circle", example: {name: "Owls"}}],
    outputs: [{object: "circle", example: {name: "Owls", date: "2027-02-04"}}],
    steps: [{id: "schedule", actor: "organiser",
      action: "Save 4 February 2027 and reopen Owls"}]}]}

{"findings": {"introduced": [], "open": 1,
  "resolved": ["lifecycle.data_object.never_read|data_object:circle"]}}
```

**Follow Ana.** A journey puts the cases in order for one persona.
Define two stages that other personas can reuse. Give Ana a visit to
each. She starts on her own. Her first real benefit is a date she can
give the readers.

```text
set_use_cases {project: "reading-circles",
  stages: [{id: "create", title: "Start a circle", use_case: "create-circle"},
           {id: "plan", title: "Set a date", use_case: "plan-session", first_value: true}],
  journeys: [{id: "organiser", visits: [
    {id: "start", stage: "create", start: "self"},
    {id: "date", stage: "plan", end: true}]}]}

{"stages": {"created": 2}, "journeys": {"created": 1}}
```

In **Analysis**, choose **Journey map** to trace Ana's visits. **Graph** shows
what links the two cases. Both use the same circle.

**Decide what to do with the hint.** Where did North come from? The
librarian confirms that branches already exist in the library directory.
With that decision, the agent can acknowledge the hint and keep the reason.

```text
set_use_cases {project: "reading-circles", acknowledgements: [{
  id: "lifecycle.data_object.never_created|data_object:branch",
  reason: "The library directory supplies the branches."}]}

{"acknowledgements": {"created": 1}}
```

**Try the built app.** Ask for the steps behind Ana's journey.

```text
analyze {project: "reading-circles", mode: "validation_plan", scope: "journey:organiser"}

{"total_steps": 2, "segments": [
  {"visit": "start", "steps": [{"id": "use_case:create-circle/save", "spec": "fe037a960fbb"}]},
  {"visit": "date", "steps": [{"id": "use_case:plan-session/schedule", "spec": "06feaae3378f"}]}
]}
```

Have the agent check the running app with Artisign Capture or a browser.
Select North, save Owls and check that it appears. Set 4 February 2027,
then reopen Owls. Suppose the circle is there but the date is blank.
The first step passed and the second failed. Copy each `id` and `spec`
from your own answer. The `spec` identifies the version of the step you
checked.

```text
set_use_cases {project: "reading-circles", validations: [
  {id: "use_case:create-circle/save", result: "pass", spec: "fe037a960fbb"},
  {id: "use_case:plan-session/schedule", result: "fail", spec: "06feaae3378f",
   note: "Owls has no date after reopening."}]}

{"validations": {"created": 2}}
```

Open **Use Cases** and select the failed step to read the note. After the
fix, repeat the check. Can Ana still see the date when she reopens Owls?

---

## 9. Anti-patterns, and why each one bites

| Anti-pattern | Why it hurts |
|---|---|
| Inline value duplicating an existing token | Silent drift: the token changes, this spot doesn't. This is the single most common failure mode. |
| New component that is an existing one with a tweak | Doubles maintenance, splits future edits, bloats `get_design_system` for every later session. Make it a variant. |
| Repeated structure across screens, never promoted | Consistency now depends on memory. The third copy will differ. |
| Writes without screenshots between them | Errors compound; you debug a pile instead of a step. |
| `get_screenshot` for geometry questions | Wildly more expensive than `inspect_node`, and less precise. |
| Reading full screens to search for something | `find_nodes` does it in one call. Full reads are the biggest avoidable token sink. |
| Regenerated / renamed node ids | Orphans comments and breaks flow edges. Ids are the anchor everything else hangs on. |
| Interactive element without `data-flow-target` | The design is unfinished: nobody can say where the click goes, and flow mode shows a dead end. |
| Metadata as an afterthought (or absent) | The next agent re-derives — or worse, contradicts — decisions you already made. |

---

## 10. Building skills from this workflow

If you run your own agents against artisign, the recommended split:

- **Start from the skill artisign ships.** `artisign setup --skill` installs it
  into the AI tools that support skills; `artisign skill` prints it so you can
  read it first. Your own skill only adds project specifics on top and does not repeat it.
- **Let the tool teach mechanics.** The MCP server instructions and the
  `get_guide` Agent Guide already cover grammar, tools, and workflow. Do not
  duplicate them into your skill — duplicated instructions drift.
- **Put project specifics in your skill.** Your brand constraints, your
  approval process, which screens exist and why, naming conventions beyond the
  defaults. That is what the tool cannot know.
- **Anchor the skill to the workflow phases.** "Session start: get_project,
  get_design_system, list_comments. Then …" — agents follow phase-shaped
  instructions much more reliably than rule-shaped ones.
- **For smaller models, lean harder on examples.** Copy the worked example from
  the Agent Guide and swap in your actual tokens and components. A concrete
  ref-clean screen in the prompt outperforms three paragraphs of rules.

---

## 11. The short version

1. Read the system before designing (`get_project`, `get_design_system`,
   `list_comments`).
2. Empty project: tokens → components → screens. Exploration inline is fine
   for the first screen of a direction; promote and sweep before screen two.
3. Screens end ref-clean: every visual value a `$token`, every repeated element
   a `$component`, every state a `data-variant`.
4. One write, one look (`get_screenshot`; `inspect_node` for geometry).
5. Second occurrence → `promote_to_system`. Name by role.
6. Wire flows while designing; keep node ids stable.
7. Answer comments; write `set_meta` while decisions are fresh.
8. Restyle via `set_tokens`, retarget via `update_refs` — never by walking
   screens.
