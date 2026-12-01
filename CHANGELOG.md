# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Features

- **Comments anchored to elements:** every comment thread belongs to a node. When a rewrite removes that node, the thread is marked `detached` instead of disappearing, and it can be moved to another node. `list_comments` returns each thread's screen, node, detached state and the agent that wrote it, and filters by `status: "detached"`. `reply_comment` can reopen and re-anchor a thread, and agents can start threads with the new `create_comment` tool.
- **Comments on the canvas:** every open thread shows as a numbered pin on its element, blue for a human and purple for an agent; a detached thread waits in amber at the screen's top-left corner. A pin opens the thread in a popover next to the element, where you reply (with @-mentions for agents), resolve, re-anchor or delete. Comment mode (the Comment tool or C) outlines the element under the pointer and starts a thread on a click. The Comments tool lists the threads in the right column, with Open and Resolved tabs; a row opens its thread.

- **Comments on mockup variants:** comment threads can anchor to a mockup variant (an authored element id, or the whole variant). `list_comments` filters by `mockup` and `variant`, `create_comment` takes `mockup` + `variant`, and `reply_comment` can re-anchor a mockup thread to another mockup node. A thread survives edits to the variant and shows as `detached` when its element or variant file is gone. `get_project` counts open mockup threads, and `get_mockup` reports them per variant.

- **Comments on use-case cards (tools and API):** comment threads can anchor to every card of the Use Cases views: a case header, a step, a branch, the outcome, a persona, a dimension, a constellation, an entity, a relationship type or a data object. The anchor is the id the use-case warnings already use (`use_case:<id>/<step-id>`, `persona:<id>`, ...). `list_comments` filters by `use_case` and `kind` and returns each thread's `item` and `node` without loading use-case content, `create_comment` takes an `item` so an agent can ask the human a question on a card, and `reply_comment` can re-anchor a thread to another card. A thread whose step, branch, case or pool entry is gone reads as `detached` and is attached again when the id comes back; `get_project` counts open card threads in `open_comment_count`. `GET /api/comments?scope=usecases` returns the threads for the preview and `POST /api/comments` takes `item` and `node_id`. Existing `comments.jsonl` files are unchanged.

- **Comments on use-case cards (browser preview):** the Comment (C) and Comments (M) tools work in all four Use Cases views, the same as in Screens. In comment mode a card is outlined with its name and a click starts a thread: the case header, a step, a branch, the outcome, a persona, a dimension, a constellation, an entity, a relationship type or a data object. Threads show as pins on the card's top-right corner (inside the row for entities and relationship types) and open in the same popover; far out (below 60% zoom) each card shows one count dot instead. The Comments pane lists the threads of the open use case or pool, each with its card's name (Step 2 · System, Entity · shop, Persona · Dana); a row, a pin or a dot pans and zooms the canvas to the card and highlights it. A thread whose card is gone is detached: its raw anchor is struck through, and Pick card moves it to another card. Threads an agent opens on a card with `create_comment` appear the same way, and the "Colour comments by author" setting applies to them too.

- **Agent avatars on the canvas and the Board:** every agent that works shows as its own avatar: a coloured circle with the first letter of its name, a name flag and a badge for what it does right now (an eye for reading, a pencil for writing, a red "!" for a failed call until its next call). On the open screen the avatar hangs at the top-left corner of the node its latest call touched; a call without a node (a whole-screen `write_html`, `get_screen`) puts it on the frame's top edge. On the Board it hangs at the node inside the screen's tile (still 20 px at any zoom), or on the tile's top edge. Agents take one of five colours in the order they connect and keep it for the session; several agents on one spot stack (the newest on the right, "+n" for the rest, one flag). An avatar glides to the next node, fades out and in when its agent moves to another screen or view, and only fades with reduced motion. It leaves when its agent goes idle. The node an agent touched is outlined with Follow off too, on the Board as well; the view never moves because of an avatar.

- **Agent avatars at the entry points and in the Agent bar:** an agent that works on something the open view does not show hangs its avatar where you would go to see it, never on the canvas twice. Another screen: its row in the screen list (a variant under a folded parent hangs on the parent). A mockup: its row with the Mockups list open, else on the Mockups tab of the list card (and a screen on its Screens tab while the Mockups list is open). Another view: under that view's tab in the top bar (Design System, Use Cases; screens and mockups under Screens), centred under the label and straddling the pill's lower edge, with a hover hint below the avatar; tabs keep their size. Use Cases: another use case on its row, or on the folded list button, and a persona or data object the open case does not show under its sub-view tab. Several agents on one spot stack. The Agent bar names the agent of each entry: the status reads "Following ux" while Follow is on (else "ux is writing home"), a new roster lists every agent with a dashed seat while it works and its avatar once it has been idle for a minute (the folded bar shows the idle ones in its head), the followed agent's row is marked, a failed call keeps its red "!" until that agent's next call, and each feed row shows its agent. An agent that sends no identity stays one plain "Agent". Nothing moves the view; Follow works as before.

- **Agent avatars inside the Mockups, Use Cases and Design System views:** while you are in the view where an agent works, its avatar hangs at the element it touches. In an open mockup: at the node inside the variant's column, or on the variant frame's top edge for a write of the whole variant or a call without a node; the node is outlined while the badge shows (dashed violet for a write, solid teal for a read). In Use Cases: a use case at the open case's header (calls do not name a step), a persona after its line in the Who cell or on its card in the Personas pool, a data object after its name in the Produces list or on its card in the Data objects pool. In the Design System: a component or pattern after the name of its entry, a call that patches one token (`set_tokens`) above that token's row, outlined while the badge shows; a call on the tokens as a whole (a replace, several paths, a read of the design system) or on a token the view does not list on the Tokens card's top edge. The avatar stays 20 px at any zoom and follows pan, zoom and scroll. When the element is not on screen after all (a variant the mockup does not have, a persona the case does not draw), the avatar hangs at the entry point that leads there instead, so an agent always has exactly one place.
- **Agent avatars at the token row:** the `activity` event names the token (`{kind: "token", name: "color.accent"}`) when a `set_tokens` patch touches exactly one path; a replace or several paths stay at the whole file. The preview hangs the avatar and its outline at that token's row and falls back to the Tokens card when the row is not on screen. The feed reads "Updated token color.accent". New optional field only: tool responses and `tools/list` are unchanged.

### Improvements

- **Comments coloured by author (setting, off by default):** the settings menu has a new switch, "Colour comments by author". Off, comments keep a neutral look (white pins with a grey rim, the theme's neutral cards and rows). On, a thread's pin, popover, pane row and Board list row take the colour of the person who opened it, soft yellow for you and soft red for an agent, and each message card inside keeps its own author's colour. Resolved threads turn grey with a check and a "Resolved" label, detached threads stay a neutral dashed ghost, and hover is always yours. Dark theme uses the same light values. The choice is stored per browser.

- **Use case list in the left card:** the Use Cases tab's list is a floating card like the Screens card (drag it by the handle, resize it with the edge, one shared width), with the search, the filters, the sort and the group tree. With a use case open the card folds to a list button that shows the number of use cases; the button unfolds it, picking a use case folds it again, and `/` unfolds it and focuses the search. With no use case open the list stays open.

- **Overlays, dialogs and project start in the new look:** the settings menu is a floating popover under the gear (Variant map is gone with the variant bar; the switches read "Follow the agent by default", "Clusters on the Board", "Flow arrows on the Board" and "Tags in the screen list"). The update notice sits under the gear in a "Notifications" region (a toast over the Agent bar's head, as designed); its command is a copy field, and a clipboard that refuses now says so and selects the text. Connect AI tools, What's New (the running version's release is marked "Installed"), the keyboard shortcuts, Open project and New project are rounded floating dialogs in the theme's colours: native modal dialogs, so Tab stays inside, Escape or a click on the dimmed page closes them and focus returns to where it was. The first tool that is installed but not connected starts expanded in Connect AI tools, the others collapsed. The folder list is a listbox (arrow keys, one tab stop), a failed open, create or recent-project open shows its error instead of staying silent, and nothing of a closed dialog stays in the page. With no project open only the brand with the "No project" picker and the settings button remain; the card, the recent projects and the empty project's get-started card are in the new look.

- **Board in the new look:** the Board's controls leave its own toolbar. Zoom is the zoom pill (5%–200%, Fit all, Shift+1/5/0/2 as in the Screens view); Comments, Show resolved, Flow arrows, Clusters and Collapse all clusters are tools in the tool bar (Comment, Inspect, Notes and Design system are greyed out with the reason); the filter result and Clear pins sit under the find field in the left card, whose list is grouped into Matches and Pinned (or Pinned and All screens) with a pin toggle on every row. Every screen is a cluster on the dotted workspace: a label with its viewport icon, name, variant count and pin mark, the main frame, thumbnails of its variants, and an Expand / Collapse toggle; a screen on the board only because it is pinned has a dashed outline, and the screen the agent is writing a violet ring and a "Writing" chip; an expanded cluster is a row of its members with a caption under each. The Board sits between the tool bar and the Agent bar, so nothing hides behind it. Flow arrows are E on the Board (F stays the Flow tool in the Screens view). Comment pins now stay pins down to 15 % zoom (the count dots start below), their count chips sit in the label row, and the tile's own pin button is a pin mark that unpins; the "agent switched you here" notice reads "The agent switched you to the Board to show N screens".

- **Comment and Inspect on the Board:** the Comment (C) and Inspect (I) tools work on the Board's tiles. Hover outlines the element under the pointer, a click in comment mode starts a thread on that screen and element (the same thread as in the Screens view and in `list_comments`), and a click in inspect mode shows the element in the Inspect panel with the same data as in the Screens view. A pin or count chip opens the full thread popover (reply, resolve, reopen, @-mention; "Open in Screens" is in its menu). Both tools work down to 30 % zoom; below it they say "Zoom in to comment" or "Zoom in to inspect", while pins, count dots and the thread list keep working. A click on empty board space does nothing in comment mode and clears the selection in inspect mode. The Comments tool opens the Comments panel on the Board too: every thread with its screen, Open and Resolved tabs, a row brings its tile into view and opens the thread; the pins on the tiles have their own switch in the panel.

- **Mockups tab:** a mockup's variants stand side by side as frames on the canvas, each under a label with the mockup icon, the variant's letter and "mockup title: variant title", and you pick one in the card's variant tree: it gets a teal ring in the tree and on the canvas. Comment pins, one comment mode and the zoom pill work across all columns. On a mockup only Comment and Comments are enabled; the other tools are greyed out with the reason. The Agent bar's note field now works on mockups: it starts a thread on the selected variant, scoped "On <mockup>, <variant>".

- **Agent bar:** the right column opens with a floating Agent bar: the Live chip (it says "Offline" while the live connection is down), what the agent is doing now (or "Idle"), the Follow the agent switch (with a paused state and a Resume button), the Activity feed of the agent's last tool calls (newest first, including failed calls and calls on something that is gone; a row that leads somewhere opens it) and a note field. A note starts a new comment thread on the open screen; it is off on the Board, while comparing and for a mockup without variants. The card can be dragged (the place is remembered per browser) and folded (the chevron or `]`); it folds by itself above an open Inspect, Notes, Comments or Differences panel. Follow and Live leave the top bar.

- **New preview shell:** the browser preview moves to a floating layout on a dotted workspace. The top bar is three floating groups (brand and project picker, the view tabs, status and settings). The Screens and Mockups lists share one left card with counts, a find field, a tag toggle and a collapsible variant tree; the card can be dragged (the place is remembered per browser) and folded. The open screen is shown alone, centred, with a frame label, and the zoom is a pill with a continuous 5%–200% slider behind the % value. The Context and Elements panels, the variant bar's tree map and the "Variant map" setting are gone; light and dark follow the design system.
- **Side tool bar and right-column panel:** a floating, icon-only tool bar between the left card and the screen holds Comment, Inspect, Notes, Comments (with the open count), Flow and Design system. The bar can be dragged and folded (kept per browser); tools show their name and key as a tooltip after about two seconds, and tools that do not apply in the current view are greyed out with the reason. Inspect (layers tree, box, design-system refs, font), Notes (screen notes, collapsible tag notes, the use cases mapped to the screen), Comments and Compare's Differences open as one floating panel in the right column. The view keys are now 1 Screens, 2 Board, 3 Design System, 4 Use Cases. The Status bar overlay and its S key are gone. Flow mode now names the target screen of the element under the pointer. The floating comment toolbar is gone: "Show resolved" is the Resolved tab of the Comments panel, and "Hide pins" is dropped.
- **Use Cases in the new chrome:** the Use Cases tab has the Agent bar on the right (status, Follow and activity, as in Screens and the Board) and the shared tool bar on the left. Personas, World and Data objects are tools in the bar: pressed while their pool is open, pressing again returns to the use cases. Comment, Inspect, Notes, Comments and Flow are greyed out there, "Not available in this view". The section tabs above the list are gone.
- **Persona pool in the new look:** the Personas pool is a page of its own beside the tool bar. A nav card lists the personas (find field, "Written by people" and "Generated from dimensions" with counts and an amber count of entries with warnings), the header carries the pool sub-nav (Personas, World, Data objects, each with its count; it follows the tool bar), the actions Dimension, Generate and New persona, and a band with one cell per persona dimension (values, counts, how many personas leave it open; a dimension of constellations is a dashed cell with a link to World). The personas are three columns of cards (written first, then generated ones dashed, then a New persona tile); a stored trait the pool cannot place rings the card in amber and never blocks a save. The persona, dimension and Generate dialogs are floating modal dialogs in the same look: Escape, the close button or a click on the dimmed page closes them (a changed form asks before it discards), Delete and a status line sit in the footer, and nothing they did before is gone.
- **World pool in the new look:** the World pool is a page of the same shell. The nav card lists Constellations, Entities and Relationship types with their counts and an amber count of entries with warnings (find field included); a row opens its dialog. The header has a band with the constellation dimensions (values, counts, how many constellations leave it open) and one dashed cell for the persona dimensions that links to Personas; the actions are Dimension (opens on Constellations), Generate and New constellation. Constellations are cards (generated ones dashed, a ringed card for a constellation with a problem), Entities and Relationship types are tables with the same columns as before and an amber second row for a warning. An empty or missing world.json shows a guide with the three steps and the four create buttons. The entity, relationship type and Generate dialogs are floating modal dialogs in the same look, the constellation dialog marks the select a warning is about; Delete and "Delete anyway" work as before.
- **Data objects pool in the new look:** the Data objects pool is a page of the same shell. The nav card lists every object with its field count and a find field (ids, names, descriptions, field names); a row opens the object. The main column is a two-column grid of object cards, each with a Field, Type and Example table (long examples end in an ellipsis, an enum's values wrap under the type) and a pencil that edits. The object dialog is a floating modal dialog with name, id, description and field rows (name, type, values or target, example, remove); an enum's example is picked from its values, and Delete asks inline and offers "Delete anyway" when something still refers to the object.

### Bugfixes

- **Follow and agent avatars in the Use Cases view (CHR-1349):** Follow now takes the view to Use Cases when an agent works on a use case (opening that case and its variant), a persona or a data object (opening its pool page), and shows the view for a call on the use cases in general (`list_use_cases`, `generate_personas`, a write that changes nothing named); a human navigation still pauses it and a removal never navigates. With Follow off, every use case call has a place: `generate_personas` had none, and a write of several items now sits on the first case it changed. Writes also name the panes they changed: the daemon compares the stored use case, persona or data object before and after a `set_use_cases` or `generate_personas` call and adds the panes to the `activity` event's `nodes` (`use_case:<id>.step:<step-id>`, `.header`, `.who`, `.when`, `.goal`, `.world`, `.inputs`, `.outputs`, `.outcome`, `.branch:<id>`, with `#<variant>` after the id for a variant, `persona:<id>`, `data_object:<id>`). The preview outlines each changed pane of the open case and hangs the avatar at the first, the way it does for the nodes of a screen. Tool responses and `tools/list` are unchanged; a failed call names no pane.
- **Flows on nodes inside a component (CHR-1348):** a component's links (the tabs of a tab bar built as a component with no slots) can now navigate. `set_flow` accepts `component:<name>#<variant>.<id>` (the flow lands on the node with that id in every variant that has it), and `data-flow-target` in `write_html kind:"component"` is stored instead of ignored. Every screen using the component gets the edge from its instance: the preview click-through, `get_screen` flow counts and `find_nodes` `has_flow` all see it, and an unknown target returns the usual `unknown_flow_target` warning. A `data-flow-target` in a pattern or mockup, which cannot become an edge, now returns a warning instead of being dropped without a word.
- **Picking a use case keeps the list open (CHR-1346):** choosing a case in the unfolded left list opens it in the storyboard and leaves the list card unfolded, with the keyboard focus still in the list. The fold button still folds it.
- **Comment pins sit where you clicked (CHR-1344):** a pin on a large element no longer floats at the element's top-right corner. A click in comment mode (or a re-anchor pick) stores where inside the element it landed, as fractions of the element's box, and the pin is drawn at that point on the Screens canvas, in the mockup columns and on the Board, following pan, zoom, a moved screen and a changed layout. Threads written before this, and threads agents create or re-anchor, keep the corner placement. `POST /api/comments` takes an optional `offsets` map and `GET /api/comments` returns `offset` on a thread that has one; the MCP tools are unchanged.

## [2.3.0] - 2026-11-21

Use cases, a new way to describe what your app does before and while you design it, plus Windows support.

### Features

- **Use cases:** define the world your app operates in, then design and build against it. Use cases are the base for screen design, and coding agents read the same spec to build the app and to write its tests. Personas, entities and starting states describe the world, data objects define the data with example values, steps map onto screens and elements, and variants cover the cases that differ. A project without use cases behaves exactly as before.
- **Use Cases tab (beta):** browse, search and edit use cases in the preview, see each step on the live screen, and manage personas, entities and data objects with dialogs.
- **Windows support:** artisign installs and runs on Windows, including setup, update, screenshots and the git auto-commit. CI now runs the full suite on Windows.
- **Slot fills:** `update_refs` can change the style or variant of an element inside a component slot, without replacing it.

### Improvements

- `get_screenshot` accepts just a node ref, and `get_screen` no longer lists the `jsx` output option that never worked.
- Writes warn when a flow points at a screen or node that does not exist, and `import_html` warns about repeated patterns like `write_html` does.
- The git auto-commit is skipped, and says so, while a merge, rebase or similar operation is unfinished; your writes still succeed.

### Bugfixes

- `promote_to_system` asks which property to promote (`property`) when a node has several, instead of silently taking the first one, and rewrites only that property.
- `delete_entity` refuses `variant` on a screen, component or pattern instead of ignoring it and deleting the whole entity.
- The live preview no longer misses a file written into a folder at the moment it is created.

## [2.2.1] - 2026-11-14

An agent skill on how to design with artisign, mockup variants in `patch_html` and `inspect_node`,
two security fixes, and one breaking change: `import_html` and `init_project` no longer accept source kind
`stitch_export`, so they no longer fetch a URL. Pass HTML as `{kind: "html"}` instead.

### Features

- **artisign skill:** artisign ships a skill (`SKILL.md`: how to design with artisign). `artisign setup` and
  the first-run connect offer ask per tool whether to install it into each AI tool that has a user-level skills
  folder (Claude Code, Codex CLI, Cursor, opencode, VS Code), after the connection step. `r` prints it first,
  `--yes` installs without asking, `artisign setup --skill` runs only this step and `artisign skill` prints the text.
  `artisign update` refreshes skills that are already installed, `artisign setup --remove` removes the `artisign`
  skill folder, and `GET /api/setup` reports each tool's skill status.
- **Agent skill tab:** the browser preview's Connect AI tools dialog has an Agent skill tab: read SKILL.md before
  installing, copy the `artisign setup --skill` command, and see each tool's skill status.
- **Mockup variants as targets:** `patch_html` and `inspect_node` accept mockup variant targets
  (`mockup:<name>#<variant>.<node-id>`).

### Improvements

- The MCP instructions and the agent guide tell agents to change the design only through artisign's tools, never
  with shell or file-edit tools (copying an image into `assets/` excepted); before, that rule covered mockups only.
- The product name is now written in lowercase, artisign, in the CLI, the browser preview, the MCP instructions,
  the docs and the package metadata.
- The MCP instructions and the agent guide name the icon font precisely and say where image files must live
  (local paths only from the project's `assets/` folder).
- A tool that is not on the machine now reads "Not found" in the MCP server tab of the Connect AI tools dialog
  (was "Not installed").

### Bugfixes

- Fonts render in every weight a token uses, not only 400, and a font named in a family-only typography token is
  fetched too.
- Parallel writes no longer drop each other's entries from the font cache.
- Auto-commits no longer fail on a machine where git has no `user.name`/`user.email`: artisign's commits are
  made as `artisign <noreply@artisign.dev>` instead. An identity you have configured, in git config or the
  environment, is used as before, and artisign never writes to your git config.

### Security

- Screen, component and mockup HTML no longer runs scripts in the headless browser of `get_screenshot` and
  `inspect_node`: every rendered document carries a `script-src 'none'` Content Security Policy, a full-`<html>`
  mockup included. `<script>`, `on*` handlers and `javascript:` URLs stay in the file but never execute — as
  in the preview, which was already sandboxed.
- The daemon rejects every HTTP request whose `Host` header is not `127.0.0.1`, `localhost` or `[::1]` on the port
  it listens on (403, before routing, `/health` included). This closes a DNS-rebinding read path: a website could
  rebind its domain to 127.0.0.1 and read project paths, designs and `/events` through same-origin GETs, which
  carry no `Origin` header. Writes were already blocked by the Origin check. Local use needs no action beyond updating. A tunnel or port forward needs
  both the hostname `127.0.0.1`, `localhost` or `[::1]` and the same port as the daemon; one that sends its own hostname
  or a different port gets 403 "host not allowed".

### Breaking changes

- `import_html` and `init_project` no longer accept source kind `stitch_export` and no longer fetch a URL. If you
  imported a Stitch export by URL, download its HTML and pass it as `{kind: "html"}`.

## [2.2.0] - 2026-10-26

A redesigned preview with light and dark themes, a settings menu, update notices and this What's New dialog.

### Features

- **Redesigned preview:** new topbar, side panels, Screens sidebar, Board and Design System views, with a light,
  dark or system theme.
- **Settings menu:** theme, view preferences, which AI tools are connected, and the running version.
- **Update notice:** Artisign checks once a day for a newer version and shows the command to update.
- **What's New:** after an update, the release notes of the new versions appear once; the settings menu reopens them.
- **Backdrops for overlays:** a screen can name another screen with `data-backdrop` and is drawn on top of it,
  for dialogs, sheets and toasts without copying the screen underneath.
- **Keyboard:** shortcuts in the preview, arrow keys in menus, focus stays inside open dialogs.

### Improvements

- Preview preferences are stored by Artisign, so every browser and every reload sees the same ones.
- An empty project shows a how-to-start guide on the canvas.
- The Context and Elements panels start collapsed and open when a mode needs them.
- Tool definitions are a third shorter, so agents spend fewer tokens per session.
- `set_meta` and `set_board_state` return short confirmations instead of echoing all data back.
- Clearer hints when an agent addresses a component or pattern like a screen.

### Bugfixes

- Flow links on content placed inside a component are no longer lost.
- `patch_html` no longer duplicates flow links.
- A component and a token with the same name no longer break each other silently.
- Choosing a project in one browser tab no longer switches the other tabs.
- `get_screen` and `get_project` report real file modification times.
- Deleting a component also removes its usage notes; `repeated_pattern` no longer warns on the screen root.
- The first screenshot after a cold start no longer times out.

## [2.1.1] - 2026-10-21

### Fixed

- `artisign update` now always restarts the running Artisign (same port, same open projects) after installing, and
  `/health` reports the version the process started with. Before, `/health` read `package.json` on every request, so an
  update that had just replaced it made the old daemon claim the new version and the restart was skipped. (CHR-886)

## [2.1.0] - 2026-10-21

One install path and a per-call project: Artisign is installed once with `npm install -g artisign`, connects to your
AI tools itself, and every tool call names its project.

### Changed

- **BREAKING:** `/mcp` no longer reads `?project=`, and never falls back to the project shown in the browser. Every tool
  except `list_projects`, `init_project` and `get_guide` takes a required `project` input — a known project's name (see
  `list_projects`) or an absolute path (opened on first use). A missing or unknown name fails with a pointer to
  `list_projects`; a name shared by several projects fails with the candidates' roots. A request that still carries
  `?project=` gets a JSON-RPC error telling the client to reconfigure (`artisign setup`). The preview's own `/api/*`
  routes are unchanged. (CHR-832)
- **BREAKING:** `artisign mcp <dir>` is gone. `artisign mcp` is now a stdio bridge to the running daemon: it forwards
  every MCP message to the daemon's `/mcp` and starts the daemon if none is running, so Claude Desktop (stdio only) gets
  the same backend as the HTTP route, including `set_board_state` and activity events. The standalone stdio server with
  its own store is removed; a daemon that stops or restarts mid-session no longer ends the session. Passing a directory
  now fails with a pointer to `artisign setup`. (CHR-830)
- The install path is `npm install -g artisign`, then `artisign`; the README and the tutorial start from it. A local
  install and `npx` as the install path are gone from the quickstart. (CHR-841)
- `/health` reports the daemon's `version`; the bridge warns on stderr when it differs from its own. (CHR-830)
- The MCP registry entry in `server.json` launches `artisign mcp` instead of the bare package. (CHR-830)

### Added

- `artisign help [command]`, `artisign <command> --help`, and `--version` / `-v`; an unknown command is a one-line
  error. (CHR-828)
- `artisign setup` connects Claude Code, Claude Desktop, Cursor (`~/.cursor/mcp.json`), Codex CLI
  (`~/.codex/config.toml`), VS Code (user-profile `mcp.json`) and opencode (`~/.config/opencode/opencode.json`) with one
  user-level `artisign` entry each, running `npx -y artisign@<version> mcp` pinned to the version that ran setup. It asks
  per detected tool (`--yes` skips the questions and is the only way to run without a terminal), replaces an existing
  entry, leaves every other entry and setting untouched, and restarts a running Artisign of an older version.
  `artisign setup --remove` removes exactly the `artisign` entries. Claude Code is driven through its own `claude mcp`
  CLI and Codex CLI through `codex mcp add/remove` when it is on PATH (`CODEX_HOME` is honoured). GUI clients (Claude
  Desktop, Cursor, VS Code) get an absolute path to the `npx` found on PATH, since a GUI app does not inherit the
  shell's PATH. A config file with comments or trailing commas is not rewritten — setup prints the entry to add by
  hand — and a symlinked config is written through. (CHR-833, CHR-836, CHR-837, CHR-838, CHR-839)
- `artisign` (and `artisign start`) offers once, in a terminal and outside CI, to connect the AI tools it finds when none
  of them has an `artisign` entry yet. Answering no is remembered (`setupDeclined` in `~/.artisign/config.json`);
  `artisign setup` works any time. (CHR-835)
- `artisign update` (also `artisign --update`) installs the latest version with `npm install -g artisign@latest`, then
  the newly installed version re-pins every existing `artisign` entry in your AI tools and restarts a running Artisign
  of an older version, on its port and with its open projects (a newer one is left alone). It does nothing when you are
  already on the latest version and never uses sudo: when npm is denied permission it prints the fix (a Node you own, or
  `npm config set prefix ~/.npm-global`). On a pnpm, bun or yarn install it prints the matching command instead; through
  npx it points to the global install. (CHR-881)
- `artisign` / `artisign start` checks the npm registry for a newer release at most once every 24 hours and prints
  `New version x.y.z — run artisign update` on stderr when there is one. The check never delays or fails a start, is
  skipped when `CI` is set or stdout is not a terminal, and is turned off with `ARTISIGN_NO_UPDATE_CHECK=1`. A newer
  cached version is printed straight from the cache. (CHR-882)
- `list_projects` lists every project the daemon has opened or created, as `{ name, root, open }`; `init_project` now
  returns `project`, the name to pass in later calls (the root when the name is taken). (CHR-829)
- The project dialogs in the preview can create a new folder, and the empty state offers a ready-made prompt for your AI
  tool ("Create an Artisign project in ~/work/acme"). (CHR-834)

## [2.0.0] - 2026-10-14

### Changed

- **BREAKING:** `get_screenshot` and `inspect_node` no longer need Playwright or
  a Chromium download. Artisign drives a browser that is already installed —
  Chrome, Edge, Brave, Chromium (Chrome DevTools Protocol) or Firefox
  (WebDriver BiDi) — headless, with a throwaway profile, through Node's built-in
  WebSocket; no library is added. `ARTISIGN_BROWSER=<path>` picks a specific
  executable. The optional `playwright` peer dependency and
  `ARTISIGN_PLAYWRIGHT_DIR` are gone. (CHR-807, ADR-007)
- **BREAKING:** Node.js ≥ 22.4 is required (was ≥ 20.19, which is end of life);
  it provides the stable global `WebSocket` the driver uses. (CHR-807)
- A mockup screenshot now reports the width of the PNG it returns — a variant
  wider than its viewport was captured in full but reported at the viewport
  width. (CHR-807)

### Added

- `get_screenshot` and `inspect_node` take an optional `browser` input
  (`"chrome"`, `"edge"`, `"brave"`, `"chromium"`, `"firefox"`) for a
  cross-browser check, and every result names the browser and version that
  rendered it (`browser`). (CHR-807)

## [1.1.4] - 2026-10-02

### Added

- `artisign` on its own (no command, or an option first — `artisign --port 4800
  ./proj`) now behaves exactly like `artisign start …` instead of exiting with
  "Unknown command". An unknown word, including a bare path as the first
  argument, still prints the usage and exits non-zero. (CHR-782)
- `artisign start` opens the preview (`http://127.0.0.1:<port>/`) in the default
  browser once the daemon is healthy, also when it was already running. Skipped
  with `--no-open` or `ARTISIGN_NO_OPEN=1`, and when `CI` is set or stdout is not
  a terminal. It uses the platform's own opener (`open` on macOS,
  `xdg-open` on Linux), adds no dependency, and when the opener fails only the URL is
  printed. `serve`, `mcp`, `status`, `stop` and `init` never open a browser.
  (CHR-782)
- Preview inspect mode labels the outlined component instance with its ref
  (e.g. `$product-card · dark`) in a devtools-style tag on the outline. The
  label keeps a constant size at any canvas zoom, is never truncated and stays
  inside the canvas. (CHR-780)

### Fixed

- Follow the agent now switches to the target's own view: the Screens tab for a
  screen or mockup target, the Design System for a component or pattern. It
  also catches a target that the very write it follows has just created (the
  `activity` event could arrive before the sidebar knew the new screen), and the
  Design System cue lands after the view has re-rendered instead of before it.
  (CHR-779)

## [1.1.3] - 2026-10-02

### Added

- `get_project` at `view: "tree"`/`"full"`: every screen entry carries
  `viewport: { width, height, declared }` — the frame it renders at.
  `declared: false` means the root declares no px width and the 390×844 phone
  default applies. (CHR-766)

### Changed

- Screen size is now documented where agents look: the MCP instructions, the
  `get_screenshot` description and the agent guide (new "Screen size"
  section) explain that a screen renders at its root's declared
  `width`/`height`, default 390×844. `get_screenshot {screen, width}` still
  fails, but the error now names that fix. Agents redesigning a desktop app
  no longer read the phone default as "Artisign is mobile-only". (CHR-766)

## [1.1.2] - 2026-10-01

### Fixed

- Preview comment mode: commenting on an element inside a component instance
  (rendered as `<instance>--<id>`) or inside a slot fill no longer fails with
  `node … was not found on screen …`. The comment anchors to the screen node
  that owns the clicked element — the instance — so `get_node` and
  `find_nodes` can always reach it. (CHR-750)

## [1.1.1] - 2026-09-30

### Fixed

- `patch_html` and `inspect_node` now address nodes inside a component
  instance's slot fill — by `<screen>.<id>` and, for `patch_html`, by
  `css_selector`. Patches edit the authored fill markup in the screen file. A
  slot's top-level fill can be replaced by one element or deleted, but not
  given siblings; an explicit id already used anywhere in the screen is
  rejected on every patch path. `find_nodes` reports a screen fill's `id` so a
  match can be acted on. `get_node` and `update_refs` still take flat-map nodes
  only. (CHR-746)
- Compare: the low-overlap banner reads "Too few shared node ids with the
  reference (x of y)" instead of claiming none are shared when up to a quarter
  are. (CHR-744)

## [1.1.0] - 2026-09-30

Screens can now be grouped into families: a state, an overlay or a step of a
screen declares that screen as its parent, and the preview shows the family as
a tree, a cluster on the Board and a side-by-side comparison. One behaviour
change reaches agents: `delete_entity` on a screen that still has variants now
fails unless it cascades.

### Added

- Screen variants: `set_meta` on a screen target takes `variant_of` (the parent
  screen) and `variant_kind` (`state`, `overlay` or `step`), stored in
  `screens/<name>.meta.json`. `variant_of: null` clears both; a missing parent,
  a self-reference and a cycle are rejected. A dangling parent — deleted or
  renamed by hand — reads as a main screen rather than an error. (CHR-728,
  ADR-006)
- `get_project` at `view: "tree"` carries `variant_of` and `variant_kind` on
  variant screens, and `get_screen` at `view: "full"` returns `variants` (direct
  children) and `reached_from` (screens with a flow into it). Both are omitted
  when empty, and `summary` is unchanged. (CHR-728)
- `set_board_state` takes `expanded`, the Board's open variant clusters, with
  the same patch shape and unknown-name gate as `pins`. It rides the existing
  `board_state` SSE event and `GET /api/board-state`, and is pruned when a
  screen is deleted. (CHR-729)
- `delete_entity` takes `cascade: true` for a screen: the whole variant subtree
  at every depth goes in one commit, `deleted_screens` lists it, and a
  `dangling_flow` warning names each flow from outside the subtree that still
  targets it. `cascade` is screen-only. (CHR-730)
- The preview's sidebar is a screen tree: variants nest under their parent with
  a kind icon and tag chips, expand state is per browser, and pinning a group
  row pins its subtree. (CHR-731)
- The screen view shows a breadcrumb and a variant tree map for a variant or a
  screen that has variants, and the inspector lists the flow sources a screen is
  "Also reached from". (CHR-732)
- Board clusters: a family is one frame around its main screen with variant
  thumbnails, expandable into one column per depth (about 8 tiles, then "+N
  more"). Which clusters are open is shared between tabs and agents through
  `set_board_state`; a per-browser Clusters On/Off toggle restores flat tiles.
  Context ancestors stay out of the tile cap and a parent with folded children
  keeps its connector. (CHR-733, CHR-735)
- Side-by-side variant compare: `Single | Compare · N` in the screen view shows
  the family's main screen, locked as reference, beside 1-3 variants, with a
  diff overlay of added, changed and removed nodes. Nodes match on authored ids
  only; below 25 % shared authored ids a column shows no diff, only a banner.
  Served by the new
  `GET /api/compare` preview route, not a tool — the surface stays at 24.
  (CHR-738)
- `artisign-ui`, the tool's own design project, is migrated onto the variant
  tree, with the concept and compare mockups that led there. (CHR-727, CHR-734,
  CHR-736, CHR-739)

### Changed

- **Agents:** `delete_entity` on a screen with variants now fails with
  `has_variants` (HTTP 409) — the message gives the subtree size and example
  names, and nothing is deleted. Delete the variants first or pass
  `cascade: true`. Screens without variants delete exactly as before. (CHR-730)
- `promote_mockup` turns a full-document mockup into a single-root screen:
  top-level `<style>` elements move into the root, several top-level nodes are
  wrapped in one `<div>` (which also carries `<body>` style and class), and
  head-only tags and `<script>` are dropped. The changes are reported in one
  `mockup_normalized` warning; a single-root mockup without `<style>` promotes
  byte-identically as before. (CHR-737)

### Fixed

- The serializer and renderer no longer entity-escape text inside `<style>`,
  which broke selectors containing `>`, `&` or `<` after any write. (CHR-737)
- The README no longer claims that `npx` rules out screenshots; it names
  `ARTISIGN_PLAYWRIGHT_DIR` as the route. (CHR-669)

## [1.0.1] - 2026-09-21

A packaging release with no behaviour change: npm version metadata is
immutable, and the `mcpName` field that proves we own the package has to sit
on a published version before the official MCP registry will accept a
listing. 1.0.0 predates the field, so the listing needs this release to point
at.

### Added

- A `server.json` at the repo root and a matching `mcpName` field in
  `package.json` prepare Artisign for listing on the official MCP registry —
  the registry verifies npm package ownership by reading `mcpName` back off
  the published package metadata, which is why the two files carry it in
  lockstep. The registry listing itself is a manual `mcp-publisher publish`
  after the npm release ships, not part of this change. (CHR-663)

## [1.0.0] - 2026-09-18

The version number is the news: every milestone from the PRD is implemented, so
Artisign stops calling itself beta. What it takes to get there in this release
is the board becoming a review surface the agent and the human share — filter,
pins, zoom, and a presentation the agent can put on — plus follow mode, which
lets the human watch an agent work in the preview rather than reload to find out
what changed. Two new signals help an agent keep a design system coherent: a
reuse metric it can ask for, and a warning when it hand-builds something that
already exists. Four fixes close the multi-project correctness gaps that surfaced
once a daemon could hold several projects open at once.

### Added

- The board's filter and pinned screens live in daemon memory, one store per open
  project, and are written through a new tool, `set_board_state` — the same one
  tool for agents over MCP and for the browser. Every reader renders from the
  `board_state` SSE broadcast, so two tabs and an agent never drift apart, and
  `GET /api/board-state` serves the initial paint. Board state is deliberately
  daemon state, not project state: nothing of it reaches the project folder. The
  tool surface goes from 23 to 24. (CHR-624, ADR-005)
- A board toolbar: a continuous 5-200 % zoom slider with step buttons and a live
  readout, `Fit all` and `100 %` as quick jumps, and a toggle that hides the flow
  edges. Ctrl/Cmd + wheel and pinch zoom around the cursor; zoom and the edge
  toggle persist per browser. Fit all is exact, so every tile is guaranteed
  inside the viewport — a real 186-screen project needs about 7.6 %, which is why
  the floor is 5 % rather than the designed 10 %. (CHR-623)
- An agent can present screens: a `board_state` change that came from an agent
  switches the open browser to the Board tab and names, in a dismissible banner,
  how many screens are on display. A change made by a human behaves exactly as
  before. (CHR-625)
- Follow mode: a topbar toggle, off by default and persisted per browser, makes
  the preview follow the agent — the view and selection move to what the agent
  touched and the affected nodes are highlighted briefly. An Activity tab beside
  Elements lists the last 50 calls and navigates on click, whether or not follow
  is on. Human navigation, comment mode and inspect mode pause following.
  (CHR-631)
- Every MCP tool call now emits one `activity` SSE event, derived from the tool
  name, its input and the handler's own response. Emission runs in a `finally`
  and can neither fail a call nor alter its response; the browser's own
  `/api/tools` path never goes through it. (CHR-630, ADR-005)
- `get_project` takes `fields:["reuse"]`: component and token coverage per screen
  and project-wide, the two as a combined score, unused components and tokens,
  and the ten screens with the lowest reuse. Project figures are the mean over
  screens, so one large screen cannot dominate. It costs nothing when not asked
  for; measured at 442 tokens against a 600 budget. (CHR-637)
- `write_html` and `patch_html` return `repeated_pattern` warnings when an ad-hoc
  element's full declaration set already occurs on another screen or matches a
  component root — the second occurrence of a pattern is exactly where it should
  be promoted. One warning per distinct pattern, capped at 8. (CHR-635)

### Changed

- `get_design_system` at `view:"tree"` now carries token values, grouped per
  bucket into one compact string, and every component's slot names beside its
  variants and usage. **Breaking:** `tree.tokens` was a `{path, kind}[]` list
  without values. On a 186-screen project the tree measures 8,974 tokens against
  a 10,000 budget, versus 70,042 for `full` — the agent guide now steers agents
  to `tree` before their first write. (CHR-636)
- The README documents the Board, Elements and Notes views and the mockup
  surface. (CHR-648)

### Fixed

- Drift warnings cover tracking, size and shorthand values, which previously
  passed unnoticed. (CHR-634)
- The project registry keys an open project by its real path, so a symlink and
  its target no longer produce two handles for one folder — two watchers, two SSE
  hubs and two board states, with an agent pinning screens the human's browser
  never saw. (CHR-650)
- Every project-scoped call the preview makes names its project instead of
  relying on the daemon-wide active-project fallback, which could answer a
  request with a different project than the tab was showing. (CHR-651)
- A rendered screen's asset and font URLs name the project they were rendered
  from. They reach the iframes as `srcdoc`, so their subresource requests hit the
  same daemon-wide fallback: a tab on project A could be served project B's image
  bytes, silently. `get_screenshot` and `inspect_node` inline their assets and
  were never affected. (CHR-653)
- A click in the activity feed pauses following, the way a sidebar click or a tab
  switch already did. Without it the view was pulled back to the agent's target
  on the next call, right after the human clicked something to look at. (CHR-652)

## [0.11.0] - 2026-09-11

Three changes an agent notices and one a human does. Component slot fills stop
being a blind spot for the read tools, the rule that trips most people writing
their first component now reaches them before they write it, and the prose
fields in the preview — screen notes, component usage, the design-system idea
and its decision bodies — render as Markdown instead of one flat paragraph.
Tag-level notes give a feature spec one home instead of a copy in every screen
that belongs to it.

### Added

- `set_meta` takes a `tag` target: `{kind:"tag", tag:"chr-244"}` with `notes`,
  stored as `tags/<tag>.meta.json`. A spec spanning several screens is written
  once against its ticket tag instead of duplicated into each screen's notes.
  `get_project {tags:[…]}` returns those notes exactly once, and `get_screen`
  at `view:"full"` carries them beside the screen's own under `tag_notes`. The
  tool surface stays at 23 — this is a target, not a tool. (CHR-596)
- The preview renders `notes`, component and pattern `usage`, the design-system
  `idea` and decision bodies, and mockup descriptions as Markdown — headings,
  lists, tables, inline and fenced code, links. The renderer builds DOM nodes
  and never parses an HTML string, so markup in a note can only ever become
  text; a link renders as an anchor only for http(s), mailto, `/` or `#`.
  (CHR-596)
- `get_node` reports a component instance's slot fills under `slots` at
  `view:"full"`, keyed by slot name, each carrying the id that fill actually
  gets in the render. `find_nodes` matches inside fills and marks such a match
  `addressable: false` with `inside` pointing at the enclosing instance.
  Fill content stays out of the flat node map, so it remains readable but not
  patchable by node ref — the tool descriptions and the agent guide now say so.
  (CHR-584)

### Changed

- `write_html` and `patch_html` state the rule that a definition must never
  style its own `data-slot` element. It was only in the server instructions and
  the agent guide before, neither of which an agent is guaranteed to read
  before its first component — the rule tripped 3 of 5 components in a real
  dogfooding run. The image-filling case gets one documented form instead of an
  undocumented attribute workaround. (CHR-578)

### Fixed

- The Markdown renderer no longer hangs on a list item that opens a block while
  indented, and no longer italicises the middle of `data_flow_target` or
  `2 * 3 * 4`. Found in review before release. (CHR-596)

## [0.10.0] - 2026-09-02

Six fixes from the backlog, in the renderer, the Playwright setup and the
validation of variant names. The first three change what an existing project
renders: markup that was silently discarded now reaches the output, so a screen
that was built around the old behaviour is worth a look after upgrading.

### Added

- `ARTISIGN_PLAYWRIGHT_DIR` names a directory whose `node_modules/playwright`
  is used for `get_screenshot` and `inspect_node`. Playwright can now live
  anywhere — a dedicated `~/.artisign-playwright`, say — instead of only in the
  tree Artisign itself was installed into, which is also what makes the
  screenshot tools usable when Artisign runs from npx's cache. (CHR-576)

### Fixed

- Attributes authored on a component instance reach the expanded root instead
  of being dropped: plain attributes such as `href`, `aria-*` and `target`, the
  instance's own `style` including token refs, and extra classes. The instance
  wins over the definition on a conflict; `style` and `class` accumulate, with
  the instance's declarations last so they win the inline cascade. The
  definition's root tag still wins. Every linked component previously rendered
  as a link to nowhere. (CHR-583)
- A component instance filling another component's slot is now expanded —
  with its own variant, nested slots and instance attributes — instead of
  falling through to the plain-element path, where its `$ref` leaked into the
  rendered HTML as a literal class. Ids authored inside a slot fill survive
  into the render and round-trip through the file; an id-less fill instance
  gets one under the expansion it fills. A cycle that runs through a
  template's own slot fill is guarded like direct nesting, while the same
  component nested through a screen-authored fill is treated as nesting.
  Unresolved refs inside slot content are reported like their top-level
  counterparts. (CHR-581)
- The README's canonical instance example — a component ref with its own
  `style`, a variant and a flow target on one element — is now a regression
  test, and README and agent guide state what an instance contributes and
  the precedence when it conflicts with the definition. (CHR-582)
- `get_screenshot` / `inspect_node`: the "Playwright is not installed" error
  names a command that works in a checkout (`npm install --no-save
  playwright`) and the directory route above. A partial or broken install (a
  half-reaped symlink, a module without `chromium.launch`) produces the same
  clean, actionable error instead of a raw `TypeError`, and says that a repair
  needs a daemon restart. Developer setup is documented in CONTRIBUTING.
  (CHR-576)
- The manual Chromium fallback launch passes `--no-sandbox` and
  `--disable-dev-shm-usage`, mirroring Playwright's own defaults, so it no
  longer dies on sandboxed Linux hosts — the environments it exists for. The
  two fallback suites run on CI again. (CHR-562)
- Variant names are validated at both doors: `promote_to_system` rejects a
  name containing `:`, `#`, `.`, `"`, `<`, `>`, `&` or whitespace before the
  definition file is assembled, and `write_html` rejects a definition whose
  `data-variant` carries one, both with `validation_failed`. Closes the
  markup-injection case where an interpolated quote wrote templates the
  caller never asked for. (CHR-556)
- The MCP server reports the installed package version rather than a second,
  hand-maintained copy of it — which this release would have left at `0.9.0`.

## [0.9.0] - 2026-08-26

First public release of Artisign, as a beta. Everything below is new because
nothing was public before; the version says 0.9 because the tool palette is not
yet under an API-stability promise.

### Added

- The CLI and the daemon on `127.0.0.1`: `init`, `start`, `serve`, `status`,
  `stop`, and a project registry that serves several projects at once.
- The MCP server over stdio and streamable HTTP, exposing the 23-tool palette.
- The file store: augmented HTML per screen, JSON tokens, atomic writes, a
  filesystem watcher, and optional auto-commit per write.
- The design system: tokens, components with variants, patterns, ref drift
  warnings and `promote_to_system`.
- The browser preview: screen list, sandboxed render, live reload over SSE,
  flow mode, comment threads and the design-system view.
- `get_screenshot` and `inspect_node` for the agent's own review loop, backed
  by Playwright as an optional peer dependency.
