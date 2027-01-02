# Designing with artisign — Agent Guide

This guide is the design methodology for agents working through the artisign
MCP tools. The server instructions cover tool *mechanics* (augmentation grammar,
tool shapes); this guide covers *how to design well*. Load it when you need the
methodology.

A short version of this guide ships as an agent skill (`artisign setup` installs it into your AI tool's
skills folder; `artisign skill` prints it). It holds the rules to follow on every task and points back here for
the details. Two task skills are installed with it: `artisign-use-cases` (write use cases and journeys with
the plan analysis) and `artisign-validate-app` (check a running app against the plan).

## Core principle

**The design system is the product. Screens are assemblies of refs.**

A screen that repeats raw hex colors and pixel values across elements is
unfinished work: it cannot be re-themed, it drifts from its sibling screens, and
every future edit costs more. Your success is measured by consistency across
screens, and consistency comes from refs (`$token`, `$component`), not from
discipline in copying values.

## Session start

0. `list_projects` returns every known project as `{name, root, open}`. Every
   other tool (bar `init_project`, `get_guide` and the workspace tools) takes a required `project`:
   a name from that list, or an absolute path. If two projects share a name,
   pass the root. To start a new project, ask the user where it should live
   before `init_project` — it returns `project`, the name to use in later calls.
1. `get_project` (default `summary` view) — screens, counts (plus `use_case_count` once the project has use cases), design-system pointer.
2. `get_design_system` at `view: "tree"` — know every token, component, and
   pattern **before** designing anything. You cannot reuse what you have not
   read. Reach for `full` only once you're about to edit a definition's
   actual markup — `tree` already carries every token's value and every
   component's slot names (those of its default variant).

Do not read full screens upfront. Load detail lazily with tiered reads.

### Working on a repository's branch (workspace)

When the design lives in a repository, work in a worktree of its own branch, never in a shared checkout:

1. `list_repos` shows the repositories (with `last_fetched_at`, and per worktree `changes`, `ahead`, `behind`); `list_repos {repo}` adds every branch and each worktree's Artisign projects (`fetch: true` refreshes the remote state first). No repository yet: `clone_repo {url}` (https or ssh; the host's git setup supplies the credentials).
2. `open_branch {repo, branch}` opens an existing branch in its own worktree; `open_branch {repo, branch, create: true, base?}` starts a new one (default base: the remote's default branch). It returns the worktree `path` and its `projects`, and works on workspace and external repositories alike.
3. Pass a project's `project` path (inside the worktree) as the `project` input of every design tool. With no project there yet, `init_project` with a `dir` that is a subfolder of the worktree (say `<path>/design`) creates one. Never write outside the returned path.
4. `commit_branch {repo, branch, message}` commits everything in that worktree (`nothing_to_commit` is not an error). `push_branch {repo, branch}` pushes it.

`get_branch_diff {repo, branch, path?, compare?, pushed?}` reads what changed on a branch with a worktree (read-only, no fetch): `uncommitted` (staged, unstaged and untracked files) and `ahead` (commits not on origin; `null` when there is no origin ref to compare with), each entry with `status` (`added`, `modified`, `deleted`, `renamed` with `old_path`), `binary` and line counts (`null` for untracked files in the list). Pass `path` (a changed file, else `file_not_changed`) to get that file's unified `patch`: cut at 64 KiB (`patch_truncated`), `null` for a binary file. Lists stop at 1000 entries per section (`truncated`). It works on external repositories too and lists every change there, also outside the Artisign project folders. Reading never contacts the remote, also in partial clones: when objects needed for `ahead` are not there, the answer keeps `uncommitted` with `base: null`, `ahead: null` and a `repo_unreadable` or `external_unreadable` warning; `path` of another file, `pushed: true` and `compare: "default"` give `git_error` when they need such an object. When the old contents of `HEAD` are not there, `uncommitted` lists the files without rename detection and with `binary`, `additions` and `deletions` `null`.

When git cannot determine what `ahead` is measured from (a damaged origin ref or a missing commit), the answer keeps `uncommitted` with its patches, has `base: null` and `ahead: null`, and says why in a `repo_unreadable` (external repository: `external_unreadable`) warning; a `path` that is not in `uncommitted` then fails with `git_error`. With `pushed: true` the call fails instead.

`pushed: true` adds what was pushed and is not in the default branch: `pushed` (entries like `ahead`, from the merge-base with `origin/<default>` up to `base`, so `pushed`, `ahead` and `uncommitted` follow one another without a gap; a file can be in several, each with that section's changes) and `pushed_commits` (without merge commits). Both are `[]` and `0` for the default branch and for a branch without `origin/<branch>`, and `null` when the default branch is unknown or unrelated, or `base` is `null`. With `path`, `pushed` holds that file's patch for this range. It is refused together with `compare: "default"`.

`compare: "default"` answers "what does this branch change" instead: the net difference between the merge-base with `origin/<default>` and the worktree, plus untracked files, so a commit or push does not alter it. The response is `{repo, branch, head, base, compared_to, uncommitted_files, ahead, behind, items, other_files, truncated, warnings}`; `ahead` and `behind` are commit counts here. Each item is `{project, kind, name, status, changed_at}`: `kind` is `screen`, `component`, `pattern`, `token` (`<bucket>.<name>`, `*` when `tokens.json` cannot be parsed), `mockup` or `use_case`, `status` is `added`, `modified` or `deleted`, and a rename is one `deleted` and one `added`. Changed files that are no design object are counted in `other_files`. `items` stops at 1000. With `path`, `items` is empty (`other_files` 0) and `files` holds that one file's net patch. When the default branch is unknown or shares no history, `base` and `compared_to` are `null` and only uncommitted work is listed. A squash-merged branch keeps listing its changes. `origin/<default>` is only as fresh as the last fetch; reading never fetches. `changed_at` is the newest of the file times of the object's uncommitted files and the author dates of the branch's own commits that touch them, never later than now; all tokens of a project share the time of its `tokens.json`; it is `null` when unknown, for example when only a merge commit changed the object.

`list_repos {recent: N}` (1 to 5000) answers "what changed last": `{workspace_root, repos, recent, folders, agents, warnings}`, newest first. `repos` carries no worktrees or branches here, only `changed_at` and `branch_count`. Each row of `recent` is `{repo, branch, default?, changed_at, local, remote, gone?, worktree, uncommitted, ahead, behind, projects, changed}`. `changed_at` is the newest of the uncommitted file times and the author dates of the branch's own commits (the tip's date for the default branch), so a fetch, a new worktree, a push or a rebase does not move it; rows without one (`null`) come last. `gone` means the upstream branch no longer exists on origin. `changed` summarises the branch against the default branch like `compare: "default"`: up to 3 `screens` names (uncommitted first), `screen_count`, and `components`, `patterns`, `tokens`, `mockups`, `use_cases`, `other_files` when above 0. `projects` lists projects with changes first. Without a worktree, `changed` is read from the commits of the local branch (else of `origin/<branch>`), with screen names ordered by name, and `projects` stays `[]`; nothing is checked out. One call computes at most 60 such rows that it has not computed before, newest first; the others carry `changed_pending: true` and are filled by later calls, so repeat the call when you need their names. `changed` is `null` without `changed_pending` when it cannot be known: a `gone` branch, an unknown default branch or no common history, or git failing on the branch; a `null` is tried again after 10 minutes. Listing never contacts the remote, also in partial clones. `folders` (only without `repo`) are project folders in no listed repository, with their last write. With `repo` only that repository is read; `fetch: true` works as above. This form does not wait behind a running fetch. A repository that cannot be read is left out with `repo_unreadable` or `external_unreadable`; a worktree that cannot be read keeps its row with `uncommitted` and `changed` `null` and the warning `worktree_unreadable`.

**External repositories.** A git checkout outside the workspace that holds an open or known project shows up in `list_repos` as `kind: "external"`: its `repo` is an absolute path (use it as the `repo` input as is), `name` is only for display. Only repositories `list_repos` currently shows are accepted. Here `open_branch`, `list_repos {repo, fetch: true}`, `commit_branch` (the branch must be checked out in a worktree; it commits only the changes inside the worktree's Artisign project folders and leaves everything else untouched, even what the human staged) and `push_branch` work with the same rules as above, with these differences for `open_branch`: the new worktree lies below the workspace root in `_external/<name>-<hash>/<branch>/` and the human's checkout keeps its branch, files and index (only the branch and the worktree entry are added to the repository); a branch already checked out somewhere, the human's checkout included, is returned where it is, so look at the returned `path`; a branch whose worktree folder is missing elsewhere is refused with `branch_checked_out` (artisign never prunes); it fetches only for `create: true` or a branch that is not there locally; hooks from the hooks folder or `core.hooksPath` do not run while the worktree is created; and `create: true` without `base` needs a known `origin/HEAD`, else `base_not_found`. While such a worktree exists, git refuses to check that branch out in the human's checkout; the human removes it with `git worktree remove`. Fetch and push need every fetch and push URL of `origin` (after `pushurl` and `insteadOf`) to be an https (no credentials) or ssh URL, else `origin_unsupported`. An unreadable repository is left out of `list_repos` with a warning, `external_unreadable` or, in the workspace, `repo_unreadable`; `list_repos {repo}` fails with `git_error` instead.

**Who is where.** `list_repos` also returns `agents`: the agents that called artisign over MCP in the last 30 minutes, with the repository, branch and project of their latest successful call and `active: true` within 60 seconds of it. Set `ARTISIGN_AGENT` so yours shows by name; callers without an identity appear as one shared entry. Shell-only agents are not visible.

`push_branch` refuses the default branch, `main`, `master`, non-fast-forward pushes and commits that touch `.github/`; it never forces. A refusal carries a `reason` (`protected_branch`, `non_fast_forward`, `github_changes`): create a new branch or ask the human instead of working around it. Ask the user for the branch name before creating one.

### Who is calling

Every activity event the daemon broadcasts carries the calling agent's id and name. Each `artisign mcp` bridge process has its own id, and its name is the
`ARTISIGN_AGENT` variable of the MCP entry (for example `ux`), or the MCP client's name when it is not set. You do
not pass your identity in tool calls. A subagent that references the `artisign` server by name uses its parent's
bridge and appears as the parent; to appear separately, the subagent defines the server inline in its
`mcpServers` with its own `ARTISIGN_AGENT`. A client that talks to `/mcp` over `url` instead of the bridge can set
`headers: {"x-artisign-agent": "<name>"}`. Comments you create or reply to carry that name as `agent` unless you
pass `agent` yourself.

## Screen size

**A screen renders at its root element's declared `width`/`height`.** That
size is the screen's frame in `get_screenshot` and `inspect_node`. A root
without a px width (plain or via a `$token`) falls back to **390×844, a
phone**. Nothing about artisign is mobile-only; the default is just a
default. Declare it on the screen's own root element — a width inside a
component definition the root instantiates (`class="$app-shell"`) does not
count.

Decide the target platform before the first screen, and declare it on every
root — as a token, so all screens share one frame:

- **Redesigning an existing product:** match its real platform. A desktop web
  app gets a desktop frame and its desktop layout (sidebars, multi-column
  grids) — never a single-column phone stack because nothing said otherwise.
- **New product:** ask, or take it from the brief.

```html
<!-- tokens: size.viewport_w = "1440px", size.viewport_h = "900px" -->
<div id="dashboard-root"
     style="width: $size.viewport_w; height: $size.viewport_h; background: $color.bg">
  …
</div>
```

Declare the height too: a screen's `get_screenshot` captures exactly that
frame, not the full page — without a height it is cut at 844px.

`get_screenshot` has no `width` for screens (that parameter is for mockups
only) — change the root's width instead. `get_project` at `view: "tree"`
reports each screen's `viewport` as `{ width, height, declared }`;
`declared: false` means the 390px default is in effect, which is almost
always a mistake on a desktop product.

## Empty project: system first, exploration allowed

On a fresh project the order is: **tokens → base components → screens.**

- Define tokens first: color palette, type scale, spacing scale, radius, shadow
  (`set_tokens`). A dozen well-named tokens beat fifty speculative ones.
- Build base components next (`write_html` with `kind: "component"`, the name
  goes in `screen`): button, input, card — the pieces every screen needs.
  Each `<template data-variant>` holds the **complete** markup of that variant,
  slots included — variants are not merged onto the default.
  **Never style a `data-slot` element itself.** An instance replaces that
  element whole, so its `style`/`class` — or a component ref on it — is
  discarded. Style a wrapper around the slot instead; `write_html` and
  `promote_to_system` warn when a definition styles a slot anyway. One catch: a wrapper sitting *directly
  under the definition root* is itself an implicit positional slot, so it is
  replaced too whenever an instance fills slots by position — including when
  an instance names a slot the definition does not declare, since that
  leftover override is then matched positionally. Root-level wrappers are
  safe only while every instance child names a slot the definition has.
  The slot's **tag** goes the same way as its styling: `<h3 data-slot>`
  filled by a `<span>` renders as a `<span>`. Nothing warns about that —
  put semantics on the wrapper too.
  **Image-filling slots are not an exception.** An `<img>` needs `width`,
  `height`, `display` to lay out correctly, which looks exactly like the
  styling this rule forbids — but the fix is the same wrapper, not a
  carve-out: the wrapper carries the frame (`max-width`, `overflow`,
  `border-radius`, `line-height: 0`), the definition's `data-slot` element
  stays bare, and each instance's own `<img>` carries its own sizing style.
  An instance styling the content it supplies is normal; only the
  *definition* styling the slot node is the bug.
  ```html
  <!-- definition -->
  <div style="max-width: 560px; border-radius: $radius.lg; overflow: hidden; line-height: 0">
    <div data-slot="image"></div>
  </div>
  <!-- instance -->
  <div class="$screenshot-frame">
    <img data-slot="image" style="display: block; width: 100%; height: auto" src="assets/hero.png" alt="">
  </div>
  ```
- Only then design screens, composed of refs. An instance may carry its own
  `style`, extra classes and plain attributes (`href`, `aria-*`, a flow
  target) — they land on the expanded root, the instance winning over the
  definition on a conflict, `style` and `class` accumulating. Its children
  fill the slots, including with other component instances. Slot-fill content
  is readable — `get_node` (view `full`) lists it under `slots`, one entry per
  fill in document order with its slot name; `find_nodes` matches inside it
  too. It never appears in `children`, and `get_node` does not take a ref into
  it. `update_refs`, `patch_html` and `inspect_node` do: give the fill
  element an explicit `id` and address it as `<screen>.<id>` (`patch_html`
  also reaches fills by `css_selector`). Change a fill element's `style` or
  token refs with `update_refs` — `token_refs` and `variant` work as on any
  screen node, refs are validated the same way, and the element keeps its id,
  flows and comments; `set_attr` still refuses `style`/`class`, and its error
  names `update_refs`. `component_ref` only rebinds a fill that already is a
  component instance (anything else: replace the fill). The authored fill markup in the
  screen file is what gets edited. A slot's top-level fill can be replaced by
  a single element or deleted, but has no siblings to insert next to; inside
  it, every operation works. A fill with no `id` has no ref — give it one.

**Exploration mode:** for the *first* screen of a new direction you may sketch
with inline values to find the design. That is a draft, not a deliverable.
Before moving on you MUST:

1. `promote_to_system` every repeated color, spacing, or element pattern.
2. Re-check the screen: every promotable value replaced by a ref
   (`update_refs` / `patch_html`).
3. A second screen with inline values is a bug — from screen two onward,
   refs only.

## Icons

Icons are the bundled **Material Symbols Rounded** font (outline only — the
file is static, no FILL axis, so there are no filled variants), predefined as
the `.icon` class on screens, components and fragment mockups:
`<span class="icon">close</span>`. Size it with `font-size` on the span. Never
declare your own `.icon` font rule or load another Material Symbols family —
a different family (e.g. Outlined) blanks every icon. Never use a Unicode
glyph. Exception: a mockup variant that is a full `<html>` document is
rendered verbatim, without the baseline — there `.icon` and the font do not
exist, so it must load its own.

## Change the design only through the tools

Screens, components, patterns, tokens, flows, mockups and comments change only
through artisign's tools — never with a shell, a script or a file-edit tool,
even for a one-line fix. The tools keep node ids, refs, the index and the
history consistent; a direct edit bypasses all of that. Copying an image file
into `assets/` is the one exception.

## Images and other assets

Image files live in the `assets/` folder of the artisign project — the folder
holding `artisign.json` — and are referenced as `src="assets/hero.png"` or
`url(assets/hero.png)`. No other local path is served: a path outside
`assets/`, or a file elsewhere in the repo, does not load. Copy such a file
into `assets/` first. (Remote `https://` URLs and `data:` URIs are not
blocked.) This holds for screens, components and mockups alike, a full `<html>`
mockup included.

## No scripts

Scripts never run — not in the preview, not in `get_screenshot` or
`inspect_node`. `<script>` elements, `on*` handler attributes and
`javascript:` URLs are kept in the file but do nothing; this holds for full
`<html>` mockups too. Show states as separate screens or variants instead.

## Exploring options with mockups

Exploration mode above covers *one* draft screen you promote before moving
on. Sometimes the question is genuinely open — several interaction models
for the same screen, or a handful of early design directions before any
design system exists at all. That is what mockups are for: `write_mockup`
one variant per option (`{mockup, variant, mode: "create", html}`, raw HTML,
no refs, no drift warnings — write whatever markup makes the option
concrete), then `get_screenshot {mockup, variant}` to look at each one.
Iterate with `write_mockup mode: "replace"` the same way you'd revise a
screen. Mockups sit outside the design system on purpose — they never touch
`screens/`, never resolve a `$ref`, and are never subject to promote
discipline while they stay mockups.

Small edits to a variant: `patch_html` with `target: {kind: "node", node:
"mockup:<name>#<variant>.<node-id>"}` (same operations as on a screen; no ref
or drift validation), and `inspect_node` takes the same ref — never edit the
files in `design/mockups/` directly. The node needs an authored `id` in the
variant (a derived id is only stable for one call, and the response warns
`missing_id`). A variant that is a full `<html>` document is patched the same
way; the rest of the document stays byte-for-byte unchanged. `class` and `style`
can be set with `set_attr` on a mockup node, since mockups have no `update_refs`.

Give every element you want reviewed an authored `id` (`write_mockup` or
`patch_html` `replace`): the human's comments on a mockup anchor to authored
ids, and a comment on an element without one lands on the nearest ancestor that
has one, else on the whole variant. Threads stay on the mockup when you
`promote_mockup`; the new screen starts without comments.

Once a direction wins, `promote_mockup {mockup, variant, screen}` copies that
one variant into a real screen via the normal `write_html` path — the mockup
itself stays on disk as exploration history; delete it with `delete_entity`
once you no longer need it. A screen has exactly one root element, so
promotion normalizes the mockup first: a full `<html>` document contributes
its `<head>` `<style>` elements and its `<body>` content; every top-level
`<style>` (head and body) moves, in document order, into the start of the
root, so the screen renders like the mockup; several top-level nodes are
wrapped in one `<div>` (a `<body>` `style` or `class` is carried onto that
`<div>`); `<script>`, `<meta>`, `<title>`, `<link>`, `<base>` and any other
`<body>`/`<html>` attribute are dropped. Whenever promotion restructures or drops anything, the response
carries a `mockup_normalized` warning — the screen then differs structurally
from the mockup file. A single-root variant without `<style>` is written
unchanged. From that point on the screen is a screen:
refs/promote discipline applies exactly as in exploration mode above — a
mockup variant is a draft too, not a deliverable, and promoting it doesn't
grandfather its inline values in.

## Existing project: refs only

When a design system already exists:

- Reuse before inventing. Check `get_design_system` for a matching token or
  component. Near-match beats new: prefer adding a `data-variant` to an
  existing component over creating a sibling component.
- A value the system lacks is a *system gap*: add a token (`set_tokens`) or
  component, then reference it. Never write the raw value inline.
- Global restyling goes through `set_tokens` — change the token, every screen,
  component, and pattern that references it follows. Never walk screens
  rewriting values.

## The review loop

After **every** `write_html` / `patch_html`:

1. `get_screenshot` for the screen (or `get_screenshot {node}` clipped to the
   changed node — much cheaper; a full ref such as `home.btn-login` or
   `mockup:<name>#<variant>.<id>` is enough, the screen or mockup is derived
   from it and a contradicting `screen`/`mockup`/`variant` fails with
   `validation_failed`) and look at the image.
2. Red outlines mark unresolved token/component/variant refs. Fix before the
   next edit.
3. For geometry and computed-value questions ("is this 44px tall?", "what color
   resolved?") use `inspect_node` — text is far cheaper than vision.

Never chain multiple writes without looking. One write, one look.

Both tools render in a browser that is already installed on the machine —
Chrome, Edge, Brave, Chromium or Firefox, found automatically; nothing to
install. Every result names the browser and version that rendered it
(`browser`). Engines differ slightly in text rasterization and rounding, so
before you call a screen done, check it once in a second installed browser:
pass `browser: "firefox"` (or `"chrome"`, `"edge"`, …) to `get_screenshot` or
`inspect_node`. Keep the everyday loop on the default browser, so consecutive
screenshots stay comparable.

If no supported browser is found, both tools fail with a message that names the
fix (install one, or set `ARTISIGN_BROWSER` to a browser executable). Everything
else in this guide works without a browser, so treat that error as a setup gap
to report — not as a bug in your design work.

### Reviewing a component before a screen uses it

`get_screenshot` on a component definition renders it in isolation. That is the
right view for the definition itself, but it cannot answer whether the component
behaves once it is filled and placed — an empty slot's layout, a copy affordance
against a full-length line, a `wide` variant breaking out of its content column.

Do not wait for the first real screen to find out. Write a scratch screen that
instantiates the component with real slot content under a real width, screenshot
that, and `delete_entity` it when the question is answered. It costs two calls
and keeps a class of defect out of the next ticket.

Keep it disposable: a scratch screen that survives the review becomes a screen
someone has to maintain.

## Promote discipline

`promote_to_system` is the ratchet that turns exploration into system:

- **Second occurrence rule:** the moment a value or element pattern appears a
  second time, promote it. Do not wait for a third.
- `kind: "token"` takes the value of one inline CSS property (`property`,
  e.g. `height`; optional only when the node has exactly one inline property —
  with several it fails with `validation_failed` and lists them, an unknown one
  fails with `not_found`) and rewrites every identical value of **that same
  property** project-wide to a ref — screens, components, and patterns alike —
  so you get consistency retroactively. An equal value on another property
  (`#fff` as `color` when you promoted `background`) is never touched. `kind: "component"` rewrites every
  structurally identical occurrence across screens, but never inside another
  component or pattern definition — a call targeting one screen node must not
  have the side effect of rewriting curated design-system source files.
  `kind: "pattern"` only creates the pattern file: patterns have no instance
  mechanism, so the source markup stays as it is.
- Name promoted entities by role, not appearance: `color.accent`, not
  `color.orange`; `btn-primary`, not `btn-rounded-blue`.

**One namespace for `class="$name"`:** a flat `$name` in `class` resolves
against component names *and* bare token member names (`eyebrow` from
`typography.eyebrow`). A name that is both is ambiguous: the node renders
unbound with a red outline, so keep the two sets disjoint. Introducing the
second meaning is guarded — `set_tokens`, `write_html` (kind `component`) and
`promote_to_system` refuse with `conflict` when it would unbind existing
nodes (the error names them; rename one side, or switch the nodes to
`data-component="name"` / a dot-path token ref like `$typography.eyebrow`),
and otherwise succeed with an `ambiguous_ref` warning. `data-component`
instances and dot-path refs are never affected, and patterns cannot collide.

`write_html`/`patch_html` also enforce the second-occurrence rule
automatically: a `repeated_pattern` warning fires when an ad-hoc, visually
styled element you just wrote (at least two real declarations — one alone
never counts) matches (after normalization) a style already used on another
screen, or a component's default-variant root. Several nodes in the same
write sharing the exact pattern collapse into one warning naming how many;
a response carries at most 8, with the rest counted in
`repeated_pattern_omitted_count`. It names the occurrence count and up to
three other screens, plus a `suggestion` — `$<component>` when one matches,
`promote_to_system` otherwise. Advisory only, like `drift` — it never blocks
the write. `import_html` returns the same `repeated_pattern` warnings. A purely layout-styled wrapper (positioning, spacing, sizing —
nothing visual) never triggers it; treat it as the tool catching what the
rule above already asks you to do yourself.

`get_project {fields: ["reuse"]}` gives the same signal at project scope:
component/token coverage per screen and overall, plus the lowest-reuse
screens. Pull it before a review to find screens that bypassed the design
system, not as a score to chase — a low number on one screen you're actively
exploring in is expected, not a defect.

## Token efficiency

These tools are built for small contexts — use the levers:

- Reads default to `summary`; request `tree`/`full` and `fields` only for what
  you will actually use.
- `find_nodes` answers cross-screen and design-system questions ("every
  button using `$color.primary`", which may live only in a component
  definition) in one call — never read all screens to search. A match with
  `source: "component"|"pattern"` carries `id_stability: "explicit"|"derived"`
  in place of a screen match's (always-stable) node ref: definition node refs
  are addressable — `get_node`, `update_refs`, `patch_html`, `inspect_node`
  and `get_screenshot` all accept
  `component:<name>#<variant>.<node-id>` / `pattern:<name>.<node-id>` — but
  only reliably stable across writes when the node carries an explicit `id`.
  A `"derived"` id is allocator-generated and only guaranteed to resolve to
  the same element for the one call you got it from — including the call
  right after your own edit. Add an explicit `id` to any definition node you
  intend to address again; a write that touches one without an explicit id
  returns a `missing_id` warning saying so. The comment tools take no
  definition node — comments anchor to what the browser renders, not to a
  definition. A `find_nodes` match found inside a component instance's slot
  fill carries `node: null`, `addressable: false`, `inside` pointing at
  the enclosing instance, and (screen matches only) its authored `id` when it has one — use that as
  `<screen>.<id>` for `patch_html` / `inspect_node`.
- Cheapest write wins: `update_refs` (no HTML parse) < `patch_html` <
  `write_html`. Full rewrites are for new screens or structural overhauls —
  the same division applies to component/pattern definitions.
- Keep `response_mode: "summary"` on writes; ask for `diff` only when you need
  to verify a tricky change. `patch_html` against a `component:`/`pattern:`
  ref only supports `"summary"` — `"diff"`/`"full"` need a canonical document
  a definition doesn't have, and are rejected rather than returning a diff
  that can't actually reflect what changed.
- Screenshot the changed node, not the whole screen, when reviewing a local edit.

## Flows

Click routes are data, not annotations. Wire navigation with
`data-flow-target` (plus `data-flow-trigger` when not `tap`) as you design, or
edit edges later with `set_flow`. A screen nobody can reach, or a CTA that goes
nowhere, is an unfinished design.

A flow whose target screen, or `<screen>.<node>`, does not exist returns an
`unknown_flow_target` warning (`write_html`, `patch_html` for the nodes it
touched, `set_flow`), naming the node and the target. The edge is still
written, so build screens in any order: the warning disappears on the next
write once the target exists.

`data-flow-target` also works on content you pass into a component's slot
(a back button filled into `$nav-bar`): the edge is keyed by that element's
own `id` (`from: "<screen>.<id>"`), so give every flow-carrying fill an `id`.
A fill with `data-flow-target` but no `id` records no edge and returns a
`missing_id` warning naming the owning instance. `set_flow` and `set_attr` do
not address a fill's flow; change it by replacing the fill (`patch_html`
`replace`, targeting the fill's id) or with `write_html`.

A component's own links carry flows too (a tab bar built as a component with
fixed links): `set_flow` on `component:<name>#<variant>.<id>`, or
`data-flow-target` in the definition via `write_html kind:"component"`. The flow
is stored once, in the definition, and every screen using the component gets an
edge from its instance (`<screen>.<instance-id>--<node-id>`, which `get_screen`
counts and `find_nodes` `has_flow` finds on the instance); the preview
navigates on click. `set_flow` writes the node in every variant that has an element with the
same explicit `id` (give the links ids), so a tab bar's four variants need one
call per link; a node without an explicit id is written in the addressed
variant only, with a warning. The `unknown_flow_target`
warning applies as on screens. A pattern is never expanded into a screen, so
`set_flow` refuses a pattern node and `data-flow-target` in a pattern or
mockup returns a `suspicious_attr` warning instead of being dropped silently.

To present work on the Board, `set_board_state` filters and pins screens and
takes `expanded` to open variant clusters (name the main screen or any of its
variants).

## Comments

The human reviews in the browser and comments on nodes; each thread shows as a
numbered pin on its element. Each design session: `list_comments`
(`status: "open"`) for open comments, address them, answer with
`reply_comment` and resolve when done.

Anchor model: a thread is anchored to a node id (`<screen>.<node-id>`, the ref
`get_node` takes), never to coordinates. Every thread in `list_comments`
carries its `screen` and `node`, so you can go straight to the element. When a
write removes or renames the node, the thread is not deleted: it comes back
with `detached: true` (`status: "detached"` lists those). Re-anchor it with
`reply_comment` `reanchor: "<screen>.<node-id>"` to the node that replaced it,
or resolve it. To raise a point yourself, `create_comment` starts a thread on a
node. Keep node `id`s stable across writes — comments and flows anchor to them,
and a generated id detaches its threads on the next rewrite.

Mockup variants take threads too. A mockup thread carries `mockup` and
`variant` instead of `screen`, and `node` is the mockup node ref
(`mockup:<name>#<variant>.<node-id>`, the form `patch_html` takes) or `null`
for the whole variant. `list_comments` filters with `mockup` (all its variants)
and `variant`; `create_comment` takes `screen` or `mockup` + `variant`, and
`reply_comment` `reanchor` takes a mockup ref or a bare id on the thread's
variant. Mockup threads anchor to authored `id` attributes only: a generated
id (`n3`) is refused with `not_found`, because it shifts with any earlier
insert. A thread is detached when its variant file is gone or its id is no
longer in the file; it survives `write_mockup`, `patch_html`, `delete_entity`
and `promote_mockup`. A thread never moves between a screen and a mockup.
`get_project` counts open mockup threads in `open_comment_count`, and
`get_mockup` and the `mockups` of `get_project` (`tree`, `full`) carry an
`open_comment_count` for every mockup or variant that has open threads.

Use-case cards take threads too (the Use Cases views: cases, steps, branches,
outcomes, personas, dimensions, constellations, entities, relationship types,
data objects). A use-case thread carries `item` instead of `screen`, and `node`
is the anchor ref, never null: the same refs the use-case warnings use.

| Card | `item` | `node` |
|---|---|---|
| case header | `use_case:<id>` | `use_case:<id>` |
| step (main flow or in a branch) | `use_case:<id>` | `use_case:<id>/<step-id>` |
| branch | `use_case:<id>` | `use_case:<id>/branch:<branch-id>` |
| outcome | `use_case:<id>` | `use_case:<id>/field:outcome` |
| pool card | `persona:<id>`, `dimension:<id>`, `constellation:<id>`, `entity:<id>`, `relationship_type:<id>`, `data_object:<id>` | the same ref |

Read them with `list_comments` before `get_use_case`: `use_case: "<id>"` lists
one case's threads (`kind` narrows to `use_case`, `outcome`, `step` or
`branch`), `kind` alone lists every thread of one card type (`persona`,
`data_object`, ...), and `node` matches one anchor exactly. The responses carry
no use-case content. Ask the human a question on a card with
`create_comment {item, node, body}` (`node` left out is the item itself), and
move a thread with `reply_comment` `reanchor` and a full ref (a bare id is
refused). Anchors are ids, never positions: a thread reads as `detached` when
its step, branch, case or pool entry is gone (an id that is written with a new
name) and attached again when the id comes back; nothing is rewritten, and
`delete_entity` leaves the comments as history. `get_project` counts open
use-case threads in `open_comment_count`.

## Handoff

`set_meta` is your contract with coding agents:

- On each **component/pattern**: `usage` — when to use it, when not, slot
  expectations.
- On the **design system**: `idea` and `decisions` — the direction and the
  choices already made, so the next agent does not relitigate them.
- On **screens**: `notes`/`tags` for anything a screenshot cannot carry
  (states, edge cases, content rules).
- On **screens**, also `variant_of` + `variant_kind` (see "Screen variants"
  below).
- On **mockups**: `tags`/`title`/`description` so an exploration is findable
  via `get_project {tags: [...]}` before it is promoted.
- On a **tag** (`target: {kind: "tag", tag}`): `notes` — a spec spanning
  several screens (e.g. a ticket), set once instead of duplicated into every
  tagged screen's own notes. No screen has to carry the tag yet.
  `get_project`/`get_screen` surface it as `tag_notes`. Renaming a tag
  orphans its old `tags/<old>.meta.json` — there is deliberately no GC, so
  re-tag the notes yourself under the new name if you rename a tag in use.

All of `notes`/`idea`/`decisions`/`usage`/a tag's own `notes` render as
Markdown in the preview — plain prose is fine, but headings/lists/code fences
show up formatted for the human reviewing.

### Screen variants

A variant is a normal screen that declares a parent in its sidecar:
`set_meta {target: {kind: "screen", screen: "dashboard-empty"}, variant_of:
"dashboard", variant_kind: "state"}`. `variant_kind` is required with
`variant_of`; `variant_of: null` clears both. One parent, any depth, never
derived from the name. Flows, refs and all write tools treat it like any other
screen. A missing parent, a self-reference or a cycle is rejected.
The same call takes `flow_role: "start"` or `"terminal"` to mark where a flow
begins or ends (`null` clears it); set it on one screen, it counts for its
variant family.

Make it a variant when the screen is the same page or task in another
condition, so a reviewer would look for it next to its parent. Make it a new
main screen when it is a different destination.

- `state` — the same view in another data or status condition (empty, error,
  loading, filled).
- `overlay` — layered over the parent: sheet, modal, popover, menu.
- `step` — a stage in a sequence that starts at the parent (wizard step,
  onboarding page).

Recurring cases:

- A snackbar or toast over a view — `overlay` of that view.
- A picker or date sheet stacked on another sheet — `overlay` of that sheet,
  not of the screen below it.
- A confirmation that replaces the sheet it came from — `step` of that sheet.

In the variants of one screen, give structural nodes stable, descriptive `id`s
(`card-list`, `empty-state`): the preview's compare view matches nodes across
screens by authored id only, so generated ids (`n12`) and text fold into their
nearest authored ancestor.

`get_project` at `view: "tree"` carries `variant_of`/`variant_kind` on variant
screens; `get_screen` at `view: "full"` adds `variants` (direct children) and
`reached_from` (screens with a flow into this one). Narrow it with `fields:
["variants", "reached_from"]` to skip the markup.

Deleting a screen that still has variants fails with `has_variants` (subtree
size and example names; nothing changes). Delete the variants first, or pass
`delete_entity {kind: "screen", name, cascade: true}` to remove the whole
subtree at every depth in one commit: `deleted_screens` lists them, their
outgoing flows are dropped, and a `dangling_flow` warning appears for each
flow from a screen outside the subtree into it, and a `mapping_stale` warning
for each use-case step mapped to a deleted screen or to a node on it (see Use
cases). `cascade` is screen-only.

### Backdrop (`data-backdrop`)

A screen root may carry `data-backdrop="<screen>"` to name another screen as
its background layer — typically an overlay variant naming its parent, so the
overlay holds only its sheet. The attribute is accepted on the screen root
only; `write_html`, `patch_html` and `promote_mockup` validate it and write
nothing on failure:

- the named screen does not exist: `not_found`
- the attribute sits on any other element (the error names it), the screen
  names itself, or the chain of backdrops leads back to it (the error names
  the chain): `validation_failed`

A longer chain (A names B, B names C) is fine; removing the attribute always
succeeds. A broken backdrop already on disk (hand edit, git checkout) never
makes a read fail.

**Building an overlay with a backdrop.** The backdrop is usually the
overlay's `variant_of` parent. The renderer puts the target's rendering under
the overlay's root as an inert, id-less layer (no clicks, no flows from it),
clipped to the overlay root's size, so you write only the sheet:

```html
<div id="sheet-root" data-backdrop="checkout" style="width: 390px; height: 844px">
  <div id="scrim" style="position: absolute; inset: 0; background: rgba(0,0,0,.4)" data-flow-target="checkout"></div>
  <div id="sheet" style="position: absolute; bottom: 0; ...">...</div>
</div>
```

Paint order: the layer sits *above* the root's own `background`, so a scrim set
as the root's background is hidden. Make the scrim a child of the root, as
above. A chain renders nested (A over B over C). The backdrop's nodes are not
the overlay's: `get_node`, `patch_html`, `inspect_node` and `get_screenshot
{node}` address the target as `"<target>.<id>"`, and an unknown ref on an
overlay says so in its `not_found` message. `get_screen` reports
`backdrop: "<target>"`; its `rendered_html` and the drift/`repeated_pattern`
checks cover the screen's own nodes only. A backdrop renders without ids, so its `<style>` rules and in-document id
references (`url(#...)`, `<use href="#...">`) do not carry over cleanly — keep
backdrop screens to inline styles and tokens. A target that is missing or a cycle
that reached disk by hand edit renders without the layer and outlines the
root in red (`data-unresolved-backdrop`).

Two advisory warnings, never blocking: `backdrop_candidate` on
`write_html`/`patch_html` when an `overlay` variant without `data-backdrop`
has at least half of its own nodes (and at least 20) repeating its parent — add
`data-backdrop="<parent>"` on the root and keep only the sheet; and
`dangling_backdrop` on `delete_entity`, once per remaining screen that still
names a deleted screen as its backdrop (the attribute is left as written).

Write metadata when the decision is fresh, not as a cleanup pass.

## Use cases (optional)

A project may hold **personas**, reusable **data objects** and **use cases**
next to its screens, in `usecases/`: specs that coding agents write and read —
what the product must do, for whom, with which data, on which screen. Use them
when the user wants spec-driven work. A
project without `usecases/` is unaffected — nothing here applies and nothing is
created until the first `set_use_cases`.

Workflow, in this order:

1. **Dimensions and personas.** A dimension is an axis along which users differ
   (`membership` with values `student`, `staff`; `branch-access`; ...).
   Define the dimensions first, then personas with `traits` (`{dimension:
   value}`). A missing trait means "any value", so one generic persona can
   stand for a homogeneous group. `generate_personas` expands the
   persona-scoped dimensions deterministically (`pairwise` by default: every value pair of two
   dimensions at least once; `all`: the full product) — preview with
   `dry_run: true`, cap with `limit`. It skips combinations an existing
   persona already covers. `truncated: true` means `limit` was reached. A dry run
   lists at most 50 `personas`; `would_create` stays the full count and
   `personas_truncated: true` says the list was cut. A call
   has a work budget: when it runs out the response carries `partial: true` and
   a `partial_result` warning, the personas written are a prefix of the full
   result, and calling again continues because covered combinations are
   skipped. `pairwise` is rejected above 1,000,000 value pairs, like `all`
   above 1,000,000 combinations — narrow `dimensions`.
2. **Data objects.** The reusable things the product handles (`loan`,
   `member`): `fields` with `name`, `type` (`string | number | boolean |
   date | datetime | enum | ref | list | object`), `values` for an enum, `ref`
   for a reference to another object, an `example`.
3. **World (optional — skip it for a plain screen spec).** The real situation
   a case plays in; it works before any data model exists. A *main entity* is
   a thing with identity that is related to a persona or another entity (an
   order, a policy, a book copy); a value without identity is a property
   state (step 4). Pool entries, set with `set_use_cases`:
   - `entities`: `{id, name, type?, traits?, object?}` (`object` names a data
     object). Entities never act and are never generated.
   - `relationship_types`: `{id, label, inverse_label?, same_traits?, field?}`.
   - `constellations`: one fixed starting world, `{id, name, traits?,
     relationships: [{from, type, to}]}`. `from` and `to` name personas or
     entities; relationships exist only inside a constellation.
   - A dimension takes `scope: "personas"` (default) or `"constellations"`; a
     persona takes `kind`: `human | agent | service | organization` — any
     outside actor. A hook is no persona, it is the `via` of one.
   - `system` is reserved for the app. A persona and an entity must not share
     an id (`ambiguous_id`; references resolve to the persona).

   `generate_personas` with `target: "constellations"` writes skeletons over
   the constellation-scoped dimensions (`relationships: []`, you fill them
   in; nothing is derived from traits). A `dimensions` entry of the other
   scope is `validation_failed`. The dry run lists `constellations` and sets
   `constellations_truncated` when it cuts the list.
4. **Use cases** — `title`, `group` (a path like `catalog/loans`), `tags`,
   `status` (`draft | ready`: how mature the spec is, not whether it is built),
   `personas`, `trigger`, `goal`, `outcome`, and:
   - Work state, priority and assignee are not use-case fields — they live in
     your ticket tracker. Link a ticket with a tag such as `proj-123`.
   - **`inputs` and `outputs` are mandatory** — at least one each, every entry
     `{object, example}` (`source` on an input, `target` on an output): what
     the case consumes and produces, with concrete example values. An
     `example` is an object with at least one key; `{}` is refused.
     A key the data object does not declare is `unknown_data_field`; a value
     that does not fit its field's type or enum `values` (`null` always fits;
     a `ref` is checked as an id string only; a `date` must be a real calendar
     date `YYYY-MM-DD`, a `datetime` ISO 8601 with `T`, e.g.
     `2026-12-01T09:30:00Z`) is `invalid_example_value`.
     Both are warnings. Step `data` `before`/`after` are checked the same way.
   - **`steps`** — the flow: `{id, actor, action, target?, data?, via?}`.
     `actor` is a persona id or `"system"`; `via` names the interface an
     outside actor uses. `data` lists the state change of a step: `{object,
     before, after}`.
   - **World fields**, all optional. `constellations`: the starting worlds the
     case holds for. `trigger`: a string, or `{text, actor?, via?, state?,
     at?}` — an action (a persona `actor`, `via` the interface, e.g.
     "webhook"; `via` only together with an `actor`, else `validation_failed`) or a state or point in time (`state` conditions, `at` an ISO
     date), never both. `state`: the starting state, entries `{subject,
     property, value}` — subject a persona, an entity or `"system"`, property a
     free name, one entry per pair. A *condition* (a branch `when`, a trigger
     `state`) also takes `op`: `eq` (default) `ne` `lt` `lte` `gt` `gte` `in`.
     Artisign stores and shows states and conditions; it never evaluates them.
5. **Variants.** Where a persona group behaves differently, add a variant, not
   a copy of the case: `{id, title, when, ...}`. `when` selects trait values
   (`{"branch-access": ["all-branches"]}`: any-of per dimension, all dimensions
   must match). A variant may override `personas`, `trigger`, `goal`,
   `outcome`, replace `inputs`/`outputs` wholesale, and change the flow with
   `steps` ops: `replace` / `insert_after` / `remove` (each by `step_id`) and
   `append`. `actors` (`{"member-ana": "staff-lee"}`) swaps the persona of the inherited
   steps whose actor is a key, once and before the ops (not chained); the base `personas`
   follow unless the variant sets its own, a value `"system"` drops the persona, and steps
   written by an op are not touched. `suggest_use_case_variants {id}` names the trait values of the persona pool
   that neither the case's personas nor an existing variant cover, with
   skeletons to fill in. Values that no pool entry carries as a trait are
   listed apart under `unpooled` (`[{dimension, values, hint}]`, per dimension
   in declared order, absent when none, not cut by `limit`): they are neither
   covered nor uncovered and get no skeleton, the `hint` names the
   `generate_personas` call that creates them. Write variants back with `set_use_cases` — `variants`
   is replaced as a whole, so read the existing ones first. `when` names at
   least one dimension, of either scope. A variant may also override
   `constellations`, merge `state` by key (an entry replaces or adds;
   `{subject, property, unset: true}` removes) and use the ops `append`
   (with `branch` to append to a branch), `add_branch`, `replace_branch` (same
   id) and `remove_branch`; `step_id` ops reach branch steps, `actors` remaps
   them and an inherited `trigger.actor` too. For a case with constellations
   `suggest_use_case_variants` also covers the constellation-scoped
   dimensions; such a skeleton carries `constellations`, not `personas`.
6. **Branches, and which mechanism for which difference.** `branches: [{id,
   title, from?, when, steps, rejoin?, outcome?}]`: an alternative path that
   forks after main-flow step `from` (absent: before the first step) when all
   `when` conditions hold, and continues at `rejoin` (absent: the case ends
   there, `outcome` says how). Step ids are unique across main flow and
   branches; no nesting — `from` and `rejoin` name main-flow steps, a deeper
   alternative is a second branch with a narrower `when`.
   - a different **goal** → a separate use case
   - a different **actor or world** (persona or constellation traits) → a
     variant
   - a different **path** given a state (data, result, time, connectivity) →
     a branch
   - a **starting state** caused by a dimension value → a variant `state`
     under that `when`; one any persona of the case can meet → a branch
     without `from`. Can you name the dimension value that causes it? Variant.
   - an outside **reason to start** → `trigger`
7. **Map steps to the design.** `step.target = {screen, node?}`. With `node`
   the step touches one element, without it the whole screen — the scope is
   derived. Use ids from `get_screen`/`find_nodes`, and **give a node an
   authored id before mapping a step to it**: a generated id (`n17`) is a
   position, not an identity, and after the screen is rewritten it can silently
   point at another element (`mapping_unstable` warns). Mappings are never
   rewritten for you, so a mapping to a regenerated screen or a removed node is
   reported as `mapping_stale` on read — and, when use cases map the screen, in
   the response of the write that broke it: `delete_entity` (screen),
   `write_html` (replace) and `patch_html` (delete, replace) add one
   `mapping_stale` warning per step the write left pointing at nothing (target
   `use_case:<id>[#<variant>]/<step>`, the same message as on read), at most 20 per response with `mapping_stale_omitted_count` for the
   rest. Mappings that were already stale before the write are not repeated.
   Projects without use cases get no extra field.
   An element inside a component instance's slot fill is mapped by its authored
   id, like any other node; a fill without an authored id, or an element of a
   backdrop layer, cannot be mapped. Branch steps map like main-flow steps.
8. **Coding agents read `get_use_case {id}`** — one call returns the use case,
   its personas, dimensions, data objects and the mapped screens with their
   nodes. For a case with a world it adds `entities`, `constellations` and
   `relationship_types`: the constellations the case lists (without `variant`,
   every variant's too), their members, and the participants named as a state,
   trigger or branch-condition subject. A mapping of a branch step carries
   `branch`. `variant: "<id>"` returns that variant resolved into a full use
   case: steps carry `change: "changed" | "added"`; what it deleted comes as
   `removed_steps`, `removed_branches` and `removed_state`. The resolver never
   evaluates a condition: the effective case holds all its branches. Browse
   with `list_use_cases` (filters `group` prefix, `persona`, `screen`, `node`,
   `tag`, `status`, `query`, `has_variants`, `constellation` (listed by the
   case or a variant), `entity` (a member of such a constellation or a subject
   of a state or condition; a persona id matches nothing here — use
   `persona`); `sort`, `cursor`, `limit` (at most 100, default 50); facet
   counts on the first page; `include: ["personas", "dimensions",
   "data_objects"]` adds the pools, `"journeys"` the `stages` and `journeys`). A summary also carries `branches` (count)
   and `constellations`.

### Journeys (optional)

A use case is a slice. A journey is the order in which one persona passes the
slices, from the start to the end. **Stages** are shared by all journeys
(`{id, title, description?, use_case?, branch?, first_value?}`; no `use_case`
means a known gap, `first_value` marks the first real benefit). A **journey**
has the persona's id: `{id, description?, visits}`, one per persona. A visit is
`{id, stage, variant?, start?: "self"|"handoff", end?, next?, meets?, note?}`.
Without `next` it goes on to the following visit, unless it is an `end`.
`next` is a list of `{to, kind, label?}`: `sequence` (several from one visit
are parallel strands), `alternative` (exactly one is taken), `wait` (something
from outside happens first), `merge` (a strand joins another), `loop` (back to
this or an earlier visit; every other kind goes forward). `meets` is a list of
`{journey, visit, kind, label?}` with another persona (`invitation`, `request`,
`answer` happen before the other visit; `joint` is at the same time), written
once, on the visit that causes it. Every journey needs a `start` and an `end`.
Mark use cases that belong to no journey on purpose with `cross_cutting: true`.
Write both with `set_use_cases {stages, journeys}`, in one call with the cases
they name; a broken reference in a stage or journey blocks the whole call.
`get_use_case` lists the visits of its stages as `journeys`.

**Key reference.** Every accepted key per entity — before `|` required, after
`|` optional; anything else is `validation_failed` (strict). Nested shapes are
named `parent.key`; `[]` is a list item. `traits` is `{dimension: value}`;
`avatar` is `{emoji, color}`.

```shapes
dimension: id name values | description scope
dimension.values[]: id label |
persona: id name | kind role description avatar traits goals generated
avatar: | emoji color
entity: id name | type description avatar traits object
relationship_type: id label | inverse_label description same_traits field
relationship_type.field: object name |
constellation: id name relationships | description traits generated
constellation.relationships[]: from type to | note
data_object: id name | description fields
data_object.fields[]: name type | description values ref example
use_case: id title inputs outputs | group tags status frequency cross_cutting personas constellations trigger goal outcome state steps branches variants
trigger (object form): text | actor via state at
state[] (use case): subject property value |
condition (trigger state, branch when): subject property value | op
input: object example | source
output: object example | target
step: id actor action | target data note via
step.target: screen | node
step.data[]: object | before after
branch: id title when steps | from rejoin outcome
variant: id title when | description personas constellations state actors trigger goal outcome inputs outputs steps
variant.state[]: subject property | value unset
step_op replace: op step_id step |
step_op insert_after: op step_id step |
step_op remove: op step_id |
step_op append: op step | branch
step_op add_branch: op branch |
step_op replace_branch: op branch_id branch |
step_op remove_branch: op branch_id |
```

(`unset: true` replaces `value` in a
variant state entry. `inputs`/`outputs` need at least one entry; a case's `status` defaults to `draft`.)

A case's optional `frequency` (`daily`, `weekly`, `monthly`, `seasonal`, `once`; absent
means unknown) says how often it runs. The weighted step cost is user steps times a
factor per year (`daily` 365, `weekly` 52, `monthly` 12, `seasonal` 4, `once` 1), so its unit
is user steps per year: an estimate for comparing use cases, not a measurement.

Writing: `set_use_cases` takes `{dimensions?, personas?, entities?,
relationship_types?, constellations?, data_objects?, use_cases?, stages?, journeys?}`, each a list of entities with an `id` (lowercase kebab-case,
chosen by you, stable — a use case id is its filename). It upserts by id; an
existing entity is merged at top level (given keys replace, arrays whole,
`null` removes a key; a `steps`, `branches` or `variants` list that drops stored ids comes back as an
`items_removed` warning naming them, per case and list, and is still written), so a status change is `{id, status: "ready"}`. The whole
call is validated before anything is written; unknown personas, data objects,
dimensions, example fields or screens only come back as warnings. The
response gives `created` and `updated` counts per kind, not the ids. Delete with
`delete_entity` kinds `persona`, `dimension`, `data_object`, `use_case`,
`entity`, `constellation`, `relationship_type`, `stage`, `journey`, `validation` (name = use-case id: clears its results; always the whole entity; `variant` is rejected for them, it only
applies to `mockup`).

A referenced pool entry is refused. For `persona`, `dimension`, `data_object`, `entity`,
`constellation` and `relationship_type`, `delete_entity` finds the references with the same
scan that used to only warn (`dangling_reference`); if there is at least one, it answers
`conflict`, lists the referrers (at most 5 ids per group, then `+N more`) and writes
nothing. Pass `force: true` to delete anyway: the entry goes, the response carries the
`dangling_reference` warnings, and nothing is repaired — the referrers stay and every read
warns about them from then on (`unknown_persona`, `unknown_dimension`, and so on). A
`use_case` that a stage names is refused the same way, naming the stages and the journeys
through them; so is a `stage` that a journey visits, and a persona that has a journey (the
journey stays). `force` on any other kind
(`screen`, `component`, `pattern`, `mockup`, `journey`) is `validation_failed`;
`force: false` is accepted everywhere. A referenced component stays refused without any
override. Guard order: `variant`, then `cascade`, then `force`, then the lookup
(`not_found`), then the reference scan.

If a case file under `usecases/cases/` fails to load, the scan cannot rule out a referrer.
For `persona`, `dimension`, `data_object`, `constellation` and `entity` (an entity only
while no persona has the same id) the delete is then refused with `conflict` even when
nothing is referenced, naming up to 5 files; repair them, or pass `force: true`. With
`force` the response adds one `invalid_file` warning per unreadable case file (target
`use_case:<id>`, at most 10) and `invalid_file_count` with the total plus `invalid_file_omitted_count` with the number not listed when there are more:
the referrer list may be incomplete. `relationship_type` never fails closed, its scan reads
no case file. `delete_entity` reads the pools strictly: a pool file with one invalid entry is
`invalid_state`, before any scan, for the files the kind reads. Per kind: `use_case` reads no
pool file (it reads the stages and journeys, and refuses as incomplete when one it needs does not load); `persona` and `dimension` read `personas.json` and `world.json`; `data_object`
reads `data-objects.json` and `world.json`; `entity` reads `world.json` and `personas.json`;
`constellation` and `relationship_type` read `world.json`. The case files are read for every
kind but `relationship_type` and `use_case` (see the fail-closed rule above).

Like design
files, `usecases/` changes only through these tools. The one exception: a file
under `usecases/` that no longer validates (hand edit, merge conflict, a newer
version's key) is repaired by hand, or a case with a valid id is removed via
`delete_entity` and written again with `set_use_cases` (the full case). How the
tools say so depends on the file. An invalid case file, and an invalid entry in
`personas.json`, `world.json` or `data-objects.json`, is skipped on reads and
reported as an `invalid_file` warning (`target` `<kind>:<id>`, `<kind>:#<index>`
for an entry without an id; `use_case:<id>` for a case file) naming the file
and the problem; everything else still loads. `list_use_cases` lists at most 10 of each
kind; `invalid_file_count` is the real number of unreadable case files and
`invalid_pool_entry_count` the real number of skipped pool entries (each present only
above 10, each with an `invalid_file_omitted_count` / `invalid_pool_entry_omitted_count` beside it: the total minus the 10 listed). `get_use_case` lists the skipped pool entries after the case's own
warnings, under its usual cap of 50 (`warning_count` is the true total), and words a reference to a skipped id as unreadable, not
missing. Writes that start from such a pool
(`set_use_cases`, `generate_personas`, `delete_entity`) fail with `invalid_state`
until the entry is repaired, so nothing is dropped silently. A file that is not
JSON or has the wrong top level fails every read of it with `invalid_state`.

World problems only warn and never block a write; the message names the fix:
unknown participants, relationship types or constellations, an entity as actor
(`entity_as_actor`), an actor or state subject outside the case's
constellations (`outside_constellation`, once per participant — actor or state or
condition subject — per case and per variant), conflicting
traits (`trait_conflict`), an entity in no constellation (`entity_unrelated`),
a branch `from` / `rejoin` that is no main-flow step (`branch_from_missing`,
`branch_rejoin_missing`), a step rewritten without the `target` it had, or a variant `replace` op whose
step lacks the base step's `target` (`mapping_removed`, `set_use_cases` only — resend the `target` to keep the mapping), or a replaced `steps`, `branches` or `variants` list that dropped stored ids (`items_removed`, `set_use_cases` only — one warning per case and list, ids in stored order). Data-object references are checked only when
`data-objects.json` exists (an empty file counts). `get_use_case` also checks
the world objects of its bundle; `set_use_cases` re-checks the constellations
whose members or relationship types the call touches.

### Plan analysis (`analyze`)

`analyze` computes over the use cases, the world, the data objects, the screens
and their flows and reports what does not add up; it never writes. Call it with
no input (`mode: "findings"`) after a round of use-case or screen work. Each
finding has a stable `id`, a `severity` (`inconsistency`, `gap`, `hint`), the
`refs` it is about and, as context, `related` refs. Fix what is wrong in the
plan; a `hint` is often intended. `not_checkable` is not a gap: data is missing
(for example a step that names a data object has no `data` block), grouped by
check and by what it needs. `skipped` names the levels that could not run.

Narrow with `scope` (`use_case:<id>`, `screen:<name>`, covering its variants,
`persona:<id>`, `data_object:<id>`, `journey:<persona-id>`, `stage:<id>`) or
`checks` (id prefixes such as `lifecycle`). Pages hold 25 findings (`limit`, at
most 100; follow `next_cursor`); the summaries come with the first page.
`include: ["metrics"]` adds step counts per use case and the screen families.

`mode: "context"` answers what surrounds one thing, before you change it. With
`scope: "use_case:<id>"`: the cases that share screens or data objects, the ones
upstream (they provide what it needs) and downstream (they use what it writes;
a state links two cases only when its subject is an entity with an `object`),
its screens and nodes, who creates, reads, updates and deletes its data objects,
and its open findings. With `scope: "screen:<name>"`, answered for the screen
and its variants: the cases and steps on it, incoming and outgoing flows with
their trigger nodes, transitions without a flow, which case needs which variant,
and the open findings. Lists are capped; a cut list carries its full length as
`<name in singular>_count`.

`mode: "impact"` asks before a change what it touches and breaks, and writes
nothing. Give exactly one of `proposal` (the input of `set_use_cases`, without
`acknowledgements` and `validations`; refused the same way a write would be) or
`rename` (`{ref: "data_object:<id>" | "state:<object>.<property>" |
"screen:<name>", to: "<new bare name>"}`). The answer lists the `affected` use
cases, screens, data objects and journeys, the findings the change would
introduce and resolve, and the direct `upstream` and `downstream` use cases.
Each `affected` list holds at most 50 entries. A cut list carries its full
count, and `next_cursor` is there while any of the four lists goes on. Call
again with the same `proposal` or `rename` and that `cursor`. A page holds
`affected`, `next_cursor` and `warnings`; findings, upstream and downstream
are in the first answer. Each page is computed from the current plan.

### Checking a running app (`validation_plan`)

To validate a built app against the plan, call
`analyze {mode: "validation_plan", scope}` with `use_case:<id>[#<variant>]` (the
main path), `use_case:<id>[#<variant>]/branch:<branch-id>` or
`journey:<persona-id>` (all visits in order; `gaps` names stages without a use
case). It lists per step actor, action, screen, node, data and `spec`, plus the
preconditions and expected outputs; conditions are listed, not evaluated, so you
set the app up. Pages hold 30 steps (`limit`, at most 100; follow
`next_cursor`). artisign runs no app: drive and look at it with your own tools.

Record each step with
`set_use_cases {validations: [{id, result, spec, note?, capture?, app_version?}]}`:
`id` and `spec` as the plan gave them, `result` `pass`, `fail` or `blocked`. An
entry replaces the stored one; artisign sets who and when. A result turns
`stale` when the step or its screen file changes afterwards (`last.stale` says
which); check it again.

**The loop.** Every `set_use_cases` call that changes the plan returns
`findings`: what this write `introduced` and `resolved` (at most 10 each, the
full number as `introduced_count` / `resolved_count`) and how many are `open` in
the whole project. Fix what you introduced. `mapping.missing_screen` is left out
there; the same response already warns with `mapping_stale`.

**Accepting a finding.** When a finding is intended, and the user agrees, record
it instead of bending the plan:
`set_use_cases {acknowledgements: [{id: "<finding id>", reason: "..."}]}`. The
reason is required (at most 500 characters); writing the same id again replaces
it. An `unknown_finding` warning says the id does not occur; without it the
id may still be unchecked, because accepting a finding never runs the analysis.
Accepted findings are hidden (`include: ["acknowledged"]` lists them with
their reason) and are never reported as introduced.
`stale_acknowledgements` names those whose finding is gone: remove them with
`delete_entity {kind: "acknowledgement", name: "<finding id>"}`, which also
takes an acceptance back.

## Anti-pattern checklist

Before calling a screen done, verify none of these apply:

- [ ] Inline hex/px values that duplicate or near-duplicate an existing token
- [ ] A new component that is an existing component with one style tweak
      (should be a variant)
- [ ] Repeated element structure across screens that is not a component/pattern
- [ ] Unresolved refs (red outlines in the screenshot)
- [ ] Interactive elements without a flow target
- [ ] Renamed or regenerated node ids on nodes that carry comments or flows
- [ ] Components without `usage` metadata

## Worked example: login screen in a fresh project

```text
1. set_tokens          → mode: "patch",
                         color.{bg,surface,text,primary,border},
                         spacing.{xs,sm,md,lg}, radius.md, type scale
2. write_html kind:"component" mode:"create" btn-primary
                       → default + <template data-variant="hover">
3. write_html kind:"component" mode:"create" input-field
4. write_html mode:"create" screen "login":
     <main id="login-root" style="background: $color.bg; padding: $spacing.lg">
       <form id="login-form" style="display: flex; flex-direction: column;
             gap: $spacing.md; background: $color.surface;
             padding: $spacing.lg; border-radius: $radius.md">
         <input id="input-email" class="$input-field">
         <input id="input-password" class="$input-field">
         <button id="btn-login" class="$btn-primary"
                 data-flow-target="dashboard">
           <span data-slot="label">Log in</span>
         </button>
       </form>
     </main>
5. get_screenshot login → check render, fix red outlines
6. set_meta component btn-primary usage:
     "Primary action, max one per screen. Use btn-secondary elsewhere."
7. list_comments → address human feedback, reply_comment, iterate
```

Every value on the screen is a ref. Restyling the whole product later is one
`set_tokens` call.
