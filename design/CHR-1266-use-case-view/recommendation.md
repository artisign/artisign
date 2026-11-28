# artisign use case view: variants and recommendation

As of: 2026-11-26, about 15:50 CET. UX Design. No approval, no self-review; UX Review is switched in by Assi when needed.
Content of all mockups: the real use case `present-ticket-on-board` and further real cases from `design/usecases/` in the repo (branch design/CHR-1257-ui-refresh). Screen images are real renderings of the mapped screens (`/api/render/<screen>` of the 2.3.0 instance), not generated images. Look: round and calm, like the CHR-1257 direction "Dock".

Mockups: Artisign mockup `use-case-view` in the project `artisign-ui` (replaces the earlier PNGs).

## V1 Brief + Inspector (master-detail, three columns)

Idea: list on the left, in the middle a "brief" with four tiles (Who, When, Goal, Outcome) and the numbered flow list; World, inputs/outputs and variants are collapsed, and the selected step opens an inspector on the right with screen image and data state. Pro: familiar from Linear/Jira, everything visible without scrolling; con: three columns make the screen small (about 370 px), and the screens of the other steps appear only as a text chip.

## V2 Storyboard (flow as a picture story) – recommendation

Idea: a band on top with Who, When, Goal and World, below it the flow as a row of step cards with the real screen image, branches as their own lane underneath and the outcome as the goal at the end; a click on a step opens a drawer on the right with the large screen, data state, inputs/outputs and previous/next. Pro: use case and screens in one glance, the way artisign is meant (spec → screens), and it fits the Dock from CHR-1257; con: flows with more than 4–5 steps (e.g. add-branch with 7) need zoom, horizontal scrolling or a compact card size.

## V3 Cards + Side Peek (collection first)

Idea: use cases as cards per group with actors, goal, mini screens and counters; a click opens a side peek on the right, as in Notion, with Who/When/Goal/Outcome, the expanded flow with small screen images and collapsed sections. Pro: best overview of many cases and quick switching without losing context; con: cards scale badly for large projects (constellation "Large": thousands of use cases), and the peek is tight for branches and data.

## Recommendation: V2 Storyboard
Rationale: Only V2 shows everything the brief asks for on opening (actor, trigger, goal, main flow, branch, outcome, status, linked screens), without scrolling and with the screens as images instead of text chips. Details are ready in the drawer, the surface stays calm. This is the core of artisign ("Review the plan"): you see what the agent wants to build, step by step on the screen. Today this takes two separate modes (detail and "Show on screens"); V2 merges them.

To take along from the other variants:
- From V1: the list as a panel behind the Dock icon "Use cases" (search, filters, groups) instead of a fixed column.
- From V3: the card view as a second list presentation (list/cards switch) for small projects.

Open points for the build (decision Christian / builder brief by Assi):
1. Behavior with long flows: shrink the card width automatically from 5 steps, or "Fit" as the default.
2. Steps without a screen (like step 1): a placeholder with the data change, as in the mockup, or a narrower card.
3. Variants: switcher in the band (today the "Base" pill); a switch marks changed/new steps on the cards.
4. Element mapping (`target.node`): marker on the screen image of the card, as today in "Show on screens".
