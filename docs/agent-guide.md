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
   "data_objects"]` adds the pools). A summary also carries `branches`
   (count) and `constellations`.

### Use case and world reference

The keys before `|` are required. The rest are optional. Unknown keys
cause `validation_failed`. Each `parent.key` names a nested shape and
`[]` marks a list item. Write `traits` as `{dimension: value}`.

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

A case defaults to `status: "draft"`.

Use `set_use_cases` to write lists of `dimensions`, `personas`, `entities`,
`relationship_types`, `constellations`, `data_objects`, `use_cases`, `stages`
or `journeys`. Choose stable lowercase ids with words separated by hyphens.
A use case's id is its file name. Entries merge by id at the top level.
Given keys replace the old values, arrays replace whole arrays and `null`
removes a key. For example, `{id: "plan-session", status: "ready"}` changes
only the status. The tool validates the whole call before writing and returns
`created` and `updated` counts per kind. Unknown personas, data objects,
dimensions, example fields and screens only come back as warnings and the
write happens. Missing references block in stages, journeys and validations. The separate `acknowledgements` and
`validations` lists replace entries by id.

Use `delete_entity` to delete a whole entry. Only mockups accept `variant`.
The `validation` kind takes a use case id as `name` and clears all results
for that case. Deleting the case also removes its results.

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
(`screen`, `component`, `pattern`, `mockup`, `journey`, `acknowledgement`, `validation`) is `validation_failed`;
`force: false` is accepted everywhere. A referenced component stays refused without any
override. Guard order: `variant`, then `cascade`, then `force`, then the lookup
(`not_found`), then the reference scan.

A screen, pattern, mockup or journey is never refused because something uses
it. A screen with variants still needs `cascade: true`, and steps that map a
deleted screen warn `mapping_stale`. A use case that other cases use only
through their data is not refused either. Read `context` first and delete a
screen or a use case only when you know who uses it.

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
step lacks the base step's `target` (`mapping_removed`, `set_use_cases` only, never for a new case and only when this write causes it: the variant or the step in it is new, the step had a target before, or the base step gets its target with this write — resend the `target` to keep the mapping), or a replaced `steps`, `branches` or `variants` list that dropped stored ids (`items_removed`, `set_use_cases` only — one warning per case and list, ids in stored order). Data-object references are checked only when
`data-objects.json` exists (an empty file counts). `get_use_case` also checks
the world objects of its bundle; `set_use_cases` re-checks the constellations
whose members or relationship types the call touches.

### Journeys (optional)

A **journey** puts use cases in the order one persona experiences them.
You choose that order. For example, an organiser creates a reading circle
before scheduling its first session.

1. Define **stages** once for all journeys. Give each an `id` and `title`,
   optionally a `description`. Set `use_case` to the case id. Add `branch`
   to follow that branch instead of the main path. Leave `use_case` out to
   mark a known gap. Set `first_value: true` where the person first gets
   the benefit, such as a confirmed date for the first session.
2. Write one journey per persona. Its `id` is the persona id. Give it an
   optional `description` and a nonempty `visits` list. A **visit** is one
   occurrence of a `stage`. Give each visit a unique `id` within the journey,
   even on a return to the same stage. Add `variant` to select a case
   variant for this visit or `note` to explain it.
3. Mark at least one entry and one exit. Use `start: "self"` when the
   person starts independently or `start: "handoff"` when another persona
   brings them in. Put multiple starts in the same journey. Mark each
   possible exit with `end: true`. The last visit needs an end or a successor.
4. Save `stages` and `journeys` with `set_use_cases`. You can include the
   personas and cases in the same call. Missing references in the submitted
   stages or journeys block the write. Set `cross_cutting: true` on the case
   itself if it belongs outside any journey, such as a password reset.

A **transition** connects visits within one journey. Omit `next` or send `next: []` to continue to the following visit, or stop at an end.
An explicit `next` replaces that default. Give each entry a distinct `to`
(visit id), a `kind` and optionally a `label`.

| Kind | Where to go |
|---|---|
| `sequence` | Continue to a later visit. Several sequences from one visit run in parallel. |
| `alternative` | Choose exactly one route. Rejoin with a sequence or another alternative. |
| `wait` | Continue after an outside event, such as a reply. |
| `merge` | Join parallel strands. The destination needs another incoming transition that is not a loop. |
| `loop` | Return to this visit or an earlier one. All other kinds go forward in the list. |

A **meeting** connects two personas. Write it once on the visit that causes
it, for example `meets: [{journey: "host", visit: "invited", kind: "invitation"}]`.
An `invitation`, `request` or `answer` puts this visit before the other one
and can supply a handoff. A `joint` meeting puts neither first and passes
no data. Each meeting can have a `label`.

Read `list_use_cases {project: "reading-circles", include: ["journeys"]}`
before replacing `visits`. Check its `dangling_reference` warnings after
changes elsewhere. For one case, `get_use_case` lists its visits as
`journeys: [{persona, visit, stage}]` when any exist.

### Plan analysis (`analyze`)

Run `analyze {project: "reading-circles"}` after a round of work. It reads
the plan without changing it. In the default mode, `findings`,
each **finding** describes one open issue in the plan.

- `check` names the rule. `severity` is `inconsistency` for a contradiction,
  `gap` for something missing or `hint` for something worth reviewing.
  `message` explains the issue.
- `refs` lists the references that identify the issue, in the check's order.
  `related` gives other places to inspect, such as steps that need a flow.
  `on_journey: true` means either list touches a journey, a stage, a case on
  a journey or a screen family that such a case uses. A **family** is a
  screen and all its variants.
- `id` joins `check` and the ordered `refs` with `|`. In each ref, escape
  `%` as `%25` first, then `|` as `%7C`. For example,
  `flow.missing_edge|screen:catalog|screen:book` identifies a direction.
  Reversing it or renaming a referenced screen changes the id. The id stays
  stable across changes to the message, severity, related steps or journey
  flag. Copy the returned id when you refer to a finding.

Findings sort by severity in the order above, then those on journeys first,
then by check and id. Filter with `scope` (`use_case:<id>`, `screen:<name>`,
`persona:<id>`, `data_object:<id>`, `journey:<persona-id>` or `stage:<id>`).
The scope matches owners in either list, including a case's steps and a
screen's family. Use `checks: ["lifecycle"]` for a whole group or give exact
check ids. Omit `checks`, or send an empty list, to see all checks.

Pass `next_cursor` back as `cursor` for the next page. The default `limit`
is 25 findings, at most 100. `total` counts all selected findings. The
first page gives open `counts` by check and the review summaries. A cut
list carries its full size, for example `related_count` beyond five refs.

**Read the limits of the result.** `skipped` names whole levels that could
not run. Without any use cases all four levels stop. `not_checkable` groups
places by `check` and `data_needed`, with a `count` and up to five `refs`.
These groups have no severity and cannot be acknowledged. Read
`invalid_file` warnings first. Unreadable plan files prevent checks that
rely on proving something absent. Zero findings alone cannot tell you
whether the plan is complete.

#### Checks by level

An **operator** is any actor except `system` and personas of kind `agent`
or `service`. An unknown actor id counts as an operator. Checks consider the
base case and resolved variants unless stated otherwise. They compare names
and links without evaluating conditions.

**Plan.** Each `inputs` entry reads its object. An `outputs` entry creates
the object or updates it if it was also an input. In step `data`, a nonempty
`after` alone creates, a nonempty `before` alone deletes, and two different
nonempty values update. Equal or empty values count as a read. If a step's
`id` or `action` names an object but the step omits `data`, the operation
is unknown. That turns a potential lifecycle finding for the object into
`not_checkable`. Free text in `source` cannot establish where an object
comes from.

A `before` of `{}` or `{exists: false}` counts like no `before`. A step whose
`before` values are all `null` creates the object only if nothing else clearly
creates it: an output that is not also an input, a step without an earlier state
or a world entity that names the object. Otherwise it is an update, such as a
return date that was `null`. So a plan that only records the return date of a
loan nobody creates gets no `never_created` finding.

| Check id | Severity | What it needs and tests | Example |
|---|---|---|---|
| `coverage.persona` | `gap` | A pool persona absent from case and variant `personas`, actor maps, trigger actors and step actors. Constellation membership alone does not count. A `generated: true` persona is a suggestion and gives no finding. The Coverage view still lists it. | No case names the librarian. |
| `coverage.dimension` | `gap` or `hint` | Dimension `values` and case `personas` or `constellations` according to `scope`. Without those participants the check is `not_checkable`. A value in the pool that no participant trait or variant `when` covers is a gap. Only unspecified traits or no pool match give a hint. | The pool includes students but only staff borrow books. |
| `lifecycle.data_object.never_created` | `hint` for one case, `gap` for two or more | Cases read, update or delete the object. No case creates it and no entity names it in `object`. Silent when one case only takes it as input and no step data uses it. | Two cases read loans that nobody creates. |
| `lifecycle.data_object.never_read` | `hint` | A case creates an object. Nothing reads, updates or deletes it and no other object's `ref` or `list` field references it. | A saved circle has no reader. |
| `lifecycle.data_object.never_deleted` | `hint` | Cases in the same `group` create two objects. The plan deletes only one of them. | Lending deletes reservations but keeps loans. |
| `state.producer` | `hint` | A case `state`, `trigger.state` or branch `when` needs a property of a data object (the subject is an entity with `object`) absent from step `data[].after` and output examples. A condition that asks for `false`, `0`, `null` or `""` with `eq` needs no producer. A state of a persona or of `system` without a producer is not reported at all. Any other subject without `object` is `not_checkable`. | A copy must be reserved but nothing sets `reserved`. |
| `vocabulary.near_duplicate` | `hint` | Two object ids or two required properties of the same object or subject match after word splitting, case and plural handling, and removal of suffixes such as `record`. | `loan` and `loan-record`. |
| `cost.frequent_long_path` | `hint` | Base `frequency` is `daily` or `weekly` and more than seven main steps have an operator. | Weekly renewals take eight user steps. |
| `cost.unknown_frequency` | `hint` | At least one case sets `frequency` and another omits it. | Renewals run weekly. Returns have no frequency. |

**Screens.** This level needs at least one screen. A mapping is a step's
`target` on the main path or a branch.

| Check id | Severity | What it needs and tests | Example |
|---|---|---|---|
| `mapping.missing_screen` | `inconsistency` | `target.screen` or its optional `node` no longer exists. If a node looks missing, also check that the screen parses. | The reserve button was removed. |
| `screen.unused` | `hint` | A screen family has no step targeting any member. | No step opens the cafe menu. |

**Flows.** This level also needs at least one edge, a flow between distinct
screens. Each operator sees their own sequence of screens. System steps
keep the current viewer. Before the first operator acts, the viewer defaults
to the trigger actor or the first operator on the path. Mark entry points
and intended exits with [screen metadata](#screen-variants).

A step without a `target` may be the way from one screen to the next. When the
operator takes such a step between two mappings and some chain of flows leads
from the first screen to the second, the pair is no finding. It is
`not_checkable` with `data_needed: "target on the step"`.

| Check id | Severity | What it needs and tests | Example |
|---|---|---|---|
| `flow.missing_edge` | `gap` or `hint` | Successive mappings to different screens for one viewer need a direct edge if the operator acts at or between them. No edge between families is a gap. An edge only on other variants or a missing link within a family gives a hint. State variants share flows across families and need no link within one. | A reader selects a book but the catalogue has no flow to its details. |
| `flow.unreachable` | `gap` | The first mapped main step for an operator has no path from any start family. Without `flow_role: "start"` the check is `not_checkable`. | The loan desk cannot be reached from Home. |
| `flow.dead_end` | `gap` | A step targets the family or another family leads to it. No member leads out or has `flow_role: "terminal"`. | The receipt has no exit. |

**Journeys.** This level needs at least one journey. A visit uses the
stage's case and branch with the visit's variant. If the variant disappears,
the visit falls back to the base case. For screen transitions, use the
journey persona's mappings if available, then the first operator's.

| Check id | Severity | What it needs and tests | Example |
|---|---|---|---|
| `journey.off_journey.use_case` | `hint` | No visited stage names the case and it lacks `cross_cutting: true`. | Nobody visits the case for cancelling a session. |
| `journey.off_journey.screen` | `hint` | Only cases flagged by the preceding check target the family. | Only cancellation opens the refund screen. |
| `journey.stage_without_use_case` | `gap` | A visit names a missing stage, a stage with no valid `use_case` or a `branch` that the case does not have in the variant of that visit. | A late reply has a stage but no case. |
| `journey.transition_without_flow` | `gap` | Needs edges and two visits with cases linked by a transition other than `wait`. Missing step `target` mappings for the viewer make it `not_checkable`. No path connects the last mapped family to the next visit's first. | No route leads from a circle to its calendar. |
| `journey.state_missing_on_path` | `hint` | A visit needs `state`, `trigger.state`, branch `when` or an object it uses before creating it. Only objects created somewhere count, and an object of an entity in the constellation of the visit's case exists. A missing object with unknown earlier step `data` is `not_checkable`. So is a property with no producer anywhere and no entity `object`, unless the subject is a persona or `system`: that is silent. | One route skips creating the circle before scheduling. |
| `journey.no_path_to_end` | `gap` | A visit's transitions reach no `end: true` visit. | Retry loops forever. |
| `journey.unreachable_visit` | `gap` | No `start` reaches the visit through transitions. | Both choices skip the review. |
| `journey.unmatched_meeting_point` | `inconsistency` | A `meets` target disappeared, a directed meeting contradicts visit order or a `handoff` start lacks an incoming directed meeting. | A host starts by invitation but nobody invites them. |

At a join, ordinary routes supply only what all of them provide. A `merge`
or directed meeting adds what its source provides. Starts ignore ordinary
incoming data. Loops and joint meetings supply nothing. The path check
looks for state at visit entry. A branch's `when` can also be met by the main
steps of the same case up to and including the step named in `from`. An output
counts when the path reaches the last main step.

`journey.state_missing_on_path` reports a gap once:

- A condition that asks for `false`, `0`, `null` or `""` with `eq` is never
  missing.
- What the world contains exists. If the constellation a visit's case starts
  in, in the variant of that visit, holds an entity with `object: X`, the data
  object `X` exists at that visit and from then on. Use this to say that
  something is there already. It gives the object, not its state: a required
  property still needs a step that sets it. An entity outside the case's
  constellations gives nothing.
- A visit with `start: "self"` brings the state it needs. The data objects it
  works with are still required.
- What a visit requires counts as there for the later visits of the same
  journey, never for another persona. A path that skips that visit still gets
  its finding.
- An input is not required when the same path creates it before any step
  reads, updates or deletes it.
- Such an assumed state of a persona or of `system` belongs to its subject.

Two limits. A persona's state is matched by object and property, not per
person. And a recorded "no", such as an inspection that found no damage, is not
asked for.

#### Review a change

**Context.** Inspect the mapped screens and nodes, shared objects and
open findings before editing a case. Each object lists the cases that
create, read, update or delete it and the steps with unknown operations.
Upstream cases supply what it needs. Downstream cases use what it writes.
Both context and impact follow direct dependencies only. They trace a
state property only when its subject is an entity linked by `object`.
A matching property name alone is too weak to establish a dependency.

Every list of a context answer holds at most 5 entries, only `screens` holds
10. Every list inside an entry holds 2, also the `related` of a finding. A cut
list carries its full count, such as `use_case_count`. Read `warnings` first:
an unreadable file is missing from the answer. Most cut lists can be read in
full with other calls, a few cannot. A family is the screen and its variants,
so repeat a screen call for each of them.

| Cut list | Where to read on |
|---|---|
| `findings` | `analyze {scope: "use_case:<id>"}` or `scope: "screen:<name>"`, paged with `cursor` |
| `missing_edges` | `analyze {scope: "screen:<name>", checks: ["flow.missing_edge"]}`, paged with `cursor`; up to 5 of the steps of each edge are in its `related` |
| `screens` of a case, their `nodes` | `get_use_case {id}`, which includes the screens of branches and variants |
| `data_objects` of a case | `get_use_case {id}`, only the objects in the data model and without the operations |
| `use_cases` of a screen or of an entry in `screens`, `shares_screens` | `list_use_cases {screen: "<name>"}`, 50 per page, then `next_cursor` |
| `steps` of a use case on a screen | `get_use_case {id}`, and `get_use_case {id, variant}` for the steps of a variant |
| `flows.out` and its triggers | `get_screen {screen, view: "full", fields: ["flows"]}` |
| `flows.in` | `get_screen {screen, view: "full", fields: ["reached_from"]}` names the screens; their own flows hold the triggers |
| `variants` | `get_project {view: "tree"}`: follow `variant_of` down from the root screen, variants of variants included |
| `shares_objects`, the cases behind an operation | `analyze {mode: "impact", rename: {ref: "data_object:<id>", to: "<unused id>"}}`, which changes nothing: `affected.use_cases` lists the cases that use one object, without the operation, in pages with `cursor` |

These have no full list:

- `related` of a finding. `analyze` returns up to 5 entries and `related_count`
  gives the total. No tool call returns the others.
- `upstream` and `downstream`. `analyze {mode: "impact", proposal: {use_cases:
  [{id: "<id>"}]}}`, which changes nothing, returns up to 20 ids each.

These calls use the [reading circles example](./design-workflow-tutorial.md#reading-circles)
after the acknowledgement. Answers show selected fields.

```text
analyze {project: "reading-circles", mode: "context", scope: "use_case:plan-session"}
{
  "related": {
    "upstream": [{"id": "create-circle", "provides": ["circle"]}],
    "downstream": []
  },
  "findings": []
}
```

Use `scope: "screen:<name>"` for the family's cases, steps and variants,
incoming and outgoing flows with trigger nodes, missing edges and open
findings.

**Impact.** Try a change without writing it. The `affected` lists name
cases, screens, data objects and journeys. Here, setting a weekly frequency
for session planning reveals that circle creation has no frequency.

Each `affected` list holds at most 50 entries. A cut list carries its full
count, and `next_cursor` is there while any of the four lists goes on. Call
again with the same `proposal` or `rename` and that `cursor`. A page holds
`affected`, `next_cursor` and `warnings`; findings, upstream and downstream
are in the first answer. Each page is computed from the current plan.

```text
analyze {project: "reading-circles", mode: "impact",
  proposal: {use_cases: [{id: "plan-session", frequency: "weekly"}]}}
{
  "affected": {"use_cases": ["plan-session"], "journeys": ["organiser"]},
  "findings": {
    "introduced": [{"check": "cost.unknown_frequency", "refs": ["use_case:create-circle"]}],
    "resolved": [], "open": 1
  },
  "upstream": ["create-circle"], "downstream": []
}
```

Supply exactly one of `proposal` or `rename`. A proposal takes the plan
fields of `set_use_cases`, excluding `acknowledgements` and `validations`.
For a rename, give `ref` (`data_object:<id>`, `screen:<name>` or
`state:<object>.<property>`) and `to` (the bare new name). Use the subject
in a state ref when it has no object.

**Write and check again.**

1. Read `findings` after each plan write with `set_use_cases`. It compares
   finding ids across the project immediately before and after that call.
   `findings.introduced` contains new unacknowledged findings without
   `related`. `findings.resolved` lists ids that disappeared, even acknowledged
   ones. A severity change alone appears in neither list. Each stops at ten.
   `introduced_count` and `resolved_count` give the totals when cut.
2. `findings.open` counts all unacknowledged findings left in the project.
   Both writes and impact omit `mapping.missing_screen` and
   `journey.off_journey.screen` from the comparison and the count, because
   `mapping_stale` and the finding of the use case say the same. Check `mapping_stale` warnings and run `analyze` for the
   full picture. A write with only acknowledgements or validation results
   returns no `findings`. If you see `analysis_failed`, the write succeeded.
   Rerun analysis before editing again.
3. Fix unintended changes, then check that the expected ids disappeared.
   Stop when you have reviewed the affected scope, resolved new mistakes
   and called out any missing evidence or decisions for the user. Leave
   unrelated findings alone.

**Acknowledgements.** The user decides whether a finding is intentional.
With their agreement, send its exact `id` and a nonblank `reason` of at most
500 characters.

```text
set_use_cases {project: "reading-circles", acknowledgements: [{
  id: "lifecycle.data_object.never_created|data_object:branch",
  reason: "The library directory supplies the branches."
}]}
```

Writing the same id again replaces the previous entry. Check `unknown_finding` warnings
for typos even though the entry was saved. A missing warning does not prove the id exists, because accepting never runs the analysis. Use `include: ["acknowledged"]`
in findings mode to see accepted findings with `acknowledged` metadata
(`reason`, `by`, `at`). They stay out of open counts and introductions.

`stale_acknowledgements` lists ids that no longer occur when the level of
their check ran and the check reported no `not_checkable` entries. An id whose
check does not exist, for example one that a later version removed, is always
listed.
Use `delete_entity` with `kind: "acknowledgement"` and the finding id as
`name` to remove a stale decision or reopen a current finding.

#### Reading the numbers

Request `include: ["metrics"]` in findings mode for project metrics, up to
20 entries each in `use_cases`, `families` and `journeys`.

- **Exact counts** describe the plan. `steps` counts base main steps,
  `branches` counts base branches and `variants` counts family members
  besides the root. A journey lists distinct `stages` in first visit order.
- **A proxy** is a plan count used to represent effort. With `basis: "proxy"`,
  `user_steps` counts operator steps on the base main path. `entry_depth`
  counts the fewest edges between families from a start to the entry
  screen, zero at a start and `null` if unknown or unreachable.
  `steps_to_first_value` counts the fewest operator steps from any start to
  a reachable `first_value` stage, or `null` if none. Each `loops` entry
  gives the fewest `user_steps` from `to` back to `from`. Both
  journey measures include both endpoint visits. A visit without a case
  costs zero. Neither measure predicts elapsed time.
- **An estimate** uses an assumption. Set `frequency` on the case when
  you know how often people expect to run it. `weighted_cost.value` estimates
  annual user steps by multiplying `user_steps` by 365 for `daily`, 52 for
  `weekly`, 12 for `monthly`, 4 for `seasonal` or 1 for `once`. It carries
  `basis: "estimate"` inside `weighted_cost`. Omit `frequency` for unknown
  usage and the estimate disappears.
- **Response tokens** measure model input. For planning, divide the JSON
  character count by four and round up. The budgets of 2,700 tokens per
  default findings page and 5,000 per default validation page are estimates.
  The tools limit items. Actual token counts depend on the model.

### Checking a running app (`validation_plan`)

1. Request `analyze {project: "reading-circles", mode: "validation_plan", scope: "journey:organiser"}`.
   Read `warnings` first. A use case with an unreadable file is missing from
   `segments` and `gaps`, so the run would look complete without it.
   Use `use_case:<id>[#<variant>]` for a main path or append
   `/branch:<branch-id>` for one branch path. For a journey, the plan
   follows the visit list once in order. `segments` lists paths with steps.
   Check `gaps` for stages without a usable case or path.
   Follow `next_cursor` with `cursor`. The default `limit` is 30 steps,
   at most 100. Keep the start of each segment. Only that page includes
   its `preconditions` and `expect`.
2. Set up the app using the starting state, branch conditions, constellations
   and example inputs in `preconditions`. Drive the running app with a
   browser or inspect it with Artisign Capture. You perform the check.
   Follow each step's `actor` and `action`. Compare any mapped `screen`
   and `node`, the data changes and the expected outcome and outputs.
   A branch that ends without rejoining uses its own outcome, if present,
   and has no outputs.
3. Send `validations` to `set_use_cases`. Copy each step's `id` and `spec`
   from the plan you tested. Set `result` to `pass` for a match, `fail` for
   an observed difference or `blocked` when you cannot check. Describe
   the evidence in an optional `note` (up to 2,000 characters). `capture` and
   `app_version` are optional and take up to 200 characters each.
   Artisign stores a capture reference as text. It sets `by` and `at` itself.

Artisign keeps the latest result per step id. An unknown step blocks the
write. A step id has the form
`use_case:<id>[#<variant>]/<step-id>`. The case and all visits using that
step share the result. A variant has separate ids. Reordering visits
preserves results and tells you nothing about travel between visits.

`spec` is a fingerprint of `actor`, `action`, `target`, `via`, `data`, the
effective case's `state` and a branch step's `when`. A second part covers
the mapped screen's HTML when available. A changed note or design token
alone leaves it current. A mismatched `spec` on write produces a
`spec_changed` warning and a stored but stale result. Read the plan again.
`last.result` and `last.at` describe the previous check. If `last.stale`
lists `step`, `screen` or both, repeat the check against the current plan.

In **Use Cases**, the base case includes its branches. Each step id counts
once. A current `fail` takes precedence, then `blocked`, then `stale`.
Otherwise all steps passed means `pass`, some passed means `partial` and
none checked means `open`.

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
