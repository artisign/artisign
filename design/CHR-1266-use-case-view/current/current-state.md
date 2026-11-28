# Current state of the use case view (artisign 2.3.0)

Captured on 2026-11-26, about 15:35 CET. Build: artisign 2.3.0 (local dist, only run, nothing changed). Captured on a separate instance with its own ARTISIGN_HOME and a copy of design/ from branch design/CHR-1257-ui-refresh (532728c). The running review instance was left untouched. The capture instance was stopped afterwards. Example: present-ticket-on-board (a real use case from the repo).

Screenshots (1440×900, @2x):
- current-01-use-case-detail-top@2x.png
- current-02-use-case-detail-scrolled-800@2x.png
- current-03-show-on-screens@2x.png

## What the view can do (UI + docs/agent-guide.md, src/preview/usecases-*.js)

- Tab "Use Cases (Beta)" with sub-tabs Use cases, Personas, World, Data objects, "+".
- List on the left: search (title, trigger, steps), filters persona, constellation, status, tag, screen, "Has variants", sorting, grouping by `group` path with counts. An entry shows status and branch/constellation counts.
- Detail: group, title, status (draft/ready), tags (ticket links), ID; "Show on screens", "Edit", menu. Variant switcher (Base, + Variant) and coverage gap ("7 trait values not covered").
- Personas with traits, trigger (actor, via), goal, outcome.
- World: constellation card with relationships and members, "Open in World".
- Flow: steps with actor, via, action, mapping (screen/element or "Not mapped"), before/after data; branches as an indented lane with when condition, steps and end/rejoin.
- Inputs and outputs: tables per data object with field, type, example value.
- "Show on screens": a separate mode, flow list on the left, screen thumbnails for each mapped step on the right with markers (Main step, Branch step, Element, Whole screen, Stale).
- Editing through dialogs, reordering by drag, editing variants, mapping (according to the files usecases-dialog, -reorder, -variant-edit, -mapping).

Data model (agent-guide.md, "Use cases"): title, group, tags, status, personas, constellations, trigger (text or {text, actor, via, state, at}), goal, outcome, inputs/outputs ({object, example, source/target}), steps ({id, actor, action, target {screen, node}, data before/after, via}), branches ({id, title, from, when, steps, rejoin, outcome}), variants ({id, title, when, overrides, step ops}), state.

## What gets in the way of the overview (own observation in the screenshots)

1. At 1440×900 the flow only starts at about 770 px. Without scrolling you see personas, trigger, goal, outcome and the world, but no step.
2. Mapped screens appear only as a text chip (`board-view-presented`). Images only exist in the separate "Show on screens" mode.
3. The world card takes a lot of space at the top, although it rarely matters for the instant overview.
4. Persona rows repeat traits as long text ("Agent · Design agent · Actor type Agent · Experience Regular").
5. Inputs/outputs as full tables with many empty example values ("—") make the page longer.
6. Everything sits in one column of about 600 px; space to the left and right stays unused.
