---
name: artisign-use-cases
description: How to write use cases and journeys in an artisign project and check them with its plan analysis — read the context, draft, write, act on the findings the write introduced, hand over what a human must decide. Use whenever you create or change personas, data objects, use cases, stages or journeys (set_use_cases), or rename or remove something they use.
---

# Writing use cases with artisign

Use cases say what the product must do, for whom, with which data, on which screen. artisign computes what does not add up (`analyze`). You write the plan and act on the findings; never re-implement a check yourself. Every call takes `project` (`list_projects`). Accepted keys, shapes and variant rules: `get_guide`, section "Use cases" — read it before your first write.

## Read first

1. `list_use_cases {include: ["personas", "dimensions", "data_objects", "journeys"]}` — what exists.
2. `analyze {mode: "context", scope: "use_case:<id>"}` or `scope: "screen:<name>"` — the neighbours of what you are about to change: shared screens and data, upstream, downstream, open findings. `get_use_case {id}` for the case itself.
3. For screen mappings, `get_project` and `find_nodes` / `get_screen`.

## Cut and name

- One case = one goal and one trigger.
- A different path given a state (data, result, time, connectivity) → a `branch`. A persona or world trait that changes behaviour → a `variant`. A different goal → another case.
- `inputs` and `outputs` are required, with concrete `example` values.
- Reuse the data objects, fields, state properties and persona ids that exist before you invent new ones. The vocabulary check is a safety net, not the rule.
- Every step that creates, changes or deletes data needs `data: [{object, before?, after?}]`: only `after` = created, `before` and `after` = changed, only `before` = deleted. The lifecycle check depends on it. A read is `{object}` or equal `before` and `after`.
- Conditions (`state`, `trigger.state`, a branch `when`): `subject` is a persona, an entity or `"system"`, never a data object; what a step does to data goes into its `data`. For the state of a data object, add an entity with `object: "<data object id>"` (`set_use_cases {entities}`) and use it as `subject`: the checks then look for the `property` in that object's step `after` and output examples.
- A message to a person without a screen (e-mail, push): a step with actor `"system"`, its `data` and no `target`; on the journeys a `meets` with the kind that fits best and a `label`.
- Map a step with `target: {screen, node?}` once the screen exists; give the node an authored `id` first.

## Journeys

Place every new case on a journey, or mark it `cross_cutting: true` (used from anywhere, such as signing in).

- `stages: [{id, title, use_case?, branch?, first_value?}]` are shared by all journeys; a stage without `use_case` is a known gap.
- `journeys: [{id: "<persona id>", visits: [{id, stage, variant?, start?, end?, next?, meets?}]}]`, one per persona, with a `start` (`self` or `handoff`) and an `end`.
- `next: [{to, kind, label?}]`, kind `sequence`, `alternative`, `wait`, `merge` or `loop`. `meets: [{journey, visit, kind, label?}]`, kind `invitation`, `request`, `answer` or `joint`, written once, on the visit that causes it.
- Lists are replaced as a whole: send all `visits` of a journey you change. Send stages and journeys in the same call as the cases they name.
- A case that fits no journey is a question for the human, not a reason to invent a journey.

## The loop

1. Read the context.
2. Draft.
3. `set_use_cases {...}`. The entries merge by `id` at top level; a `steps`, `branches` or `variants` list you send replaces the stored one.
4. Read `warnings`, then `findings.introduced` (`introduced_count` when more). It compares only with the state just before this write, so keep the ids introduced by all your writes in one list and tick off those in `findings.resolved`. Fix the open ones with the next write.
5. Repeat until your list is empty or the rest need a human decision. If a finding on it is still there after three writes, stop and ask. Before you stop, run `analyze` without `scope` (follow `next_cursor`; a scope hides some findings) and compare it with your list.

Then check the journeys once: `analyze {scope: "journey:<persona id>"}`. `not_checkable` means data is missing, not that the plan is wrong; a `hint` is often intended.

## Before a rename or a removal

`analyze {mode: "impact", rename: {ref, to}}` with `ref` `data_object:<id>`, `state:<object>.<property>` or `screen:<name>`, or `analyze {mode: "impact", proposal: {...}}` with what you would pass to `set_use_cases`. It writes nothing and lists what is affected and which findings would appear or disappear. It does not carry out a rename: you make the changes. Before a removal, read who uses it: `context` for a use case or screen, `analyze {scope: "data_object:<id>"}` for a data object (`context` takes only `use_case:` and `screen:`). `delete_entity` protects only a referenced persona, dimension, data object, entity, constellation or relationship type, a stage on a journey and a use case on a stage. It deletes a screen that steps still map, or a use case that others use only through data. Do not use `force` without the human's yes.

## Do not

- Do not fix findings your write did not introduce, unless you were asked to.
- Never acknowledge a finding on the human's behalf. Propose it with a reason; only after their yes: `set_use_cases {acknowledgements: [{id, reason}]}`.
- Do not bend the plan to silence a finding that is right, for example by removing a `target` or changing the `kind` of a transition only to lose it.

## Hand over

Report in a few lines: what you wrote, which findings are left open and why, which need a decision (with your proposal), and what you acknowledged on the human's instruction.
