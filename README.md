# artisign

artisign is a free, open-source design tool for coding agents.

Your agent writes use case specs and designs screens through MCP, you review both in the browser and leave comments, and everything stays as plain files in your project. It runs locally, needs no account and collects no telemetry.

[![artisign/artisign MCP server](https://glama.ai/mcp/servers/artisign/artisign/badges/score.svg)](https://glama.ai/mcp/servers/artisign/artisign)

One Node process on `127.0.0.1`. No database, no accounts, no hosting.

**Status:** Stable (`2.5.0`) — CLI, store, parser/model, the MCP surface (38 tools, including the use-case and workspace tools), browser preview with live reload/flows/comments, screen variants with side-by-side compare, the design system (tokens, variants, drift warnings, `promote_to_system`), plan analysis and packaging are all implemented. artisign designs its own browser preview — see [Designed with itself](#designed-with-itself).

## Why

1. **Consistency across screens** — the design system is first-class; screens store refs, never inline values
2. **Token efficiency** — tiered reads, field selection, diff mode on writes
3. **Flows as first-class** — click routes are data, not documentation
4. **Render determinism** — the preview renders the source, so preview equals output by construction

## Install

**Requirements.** Node.js ≥ 22.4 on **macOS, Linux or Windows** (see [Windows support](#windows-support)). For screenshots, a browser that is already installed: Chrome, Edge, Brave, Chromium or Firefox — see **Screenshots** below.

```bash
npm install -g artisign
artisign
```

1. `npm install -g artisign` — once.
2. `artisign` — starts artisign's background process (the *daemon*), opens the preview in your browser and, on first run, offers to connect your AI tool. After connecting, quit and reopen the AI tool so it picks up the new entry.
3. Ask your AI tool to create or open a project: *"Create an artisign project in ~/work/acme"*. The project folder (and any missing parent folders) is created for you; the AI tool passes an absolute path, since artisign does not expand `~` itself. Writes are committed to git automatically (`autoCommit`, on by default) — artisign runs `git init` in the project on the first write, needs `git` installed for that, and skips the commit rather than fail when it is missing or the folder sits inside another repo. No git identity is required: on a machine where git has no `user.name`/`user.email`, artisign's commits are made as `artisign <noreply@artisign.dev>`; an identity you have configured (git config, or `GIT_AUTHOR_*`/`GIT_COMMITTER_*` in the environment) is used as it is, and artisign never writes to your git config.

**Check it works.** Ask your AI tool *"List my artisign projects"* — it calls `list_projects` and the project you just created appears, and in the preview's project picker too.

**Two copies, one version.** The global install is the `artisign` command you type. Your AI tool's entry runs the same version, pinned, through `npx` (downloaded once on its first launch) as a small stdio bridge; `artisign update` keeps the two in step. Whichever starts first — you with `artisign`, or the bridge when your AI tool connects — starts the daemon; both use the same `~/.artisign` and port, so there is only ever one. The daemon inherits the environment of the process that started it: to make a variable such as `ARTISIGN_BROWSER` stick, run `artisign` from your shell before your AI tool does (`artisign stop` first if it is already running); putting it in the entry's `env` also works, but `artisign setup` rewrites entries, so add it again after an update.

**Updating.** Run `artisign update` (also `artisign --update`). It installs the latest version with `npm install -g artisign@latest`, re-pins the `artisign` entries in your AI tools to it and restarts a running artisign of an older version with its open projects. Then quit and reopen your AI tool, so it launches the re-pinned entry. It does nothing when you are already on the latest version, and never uses `sudo`. Nothing is updated automatically: `artisign` checks the npm registry for a newer release at most once a day and prints one line (`New version x.y.z — run artisign update`) when there is one. Set `ARTISIGN_NO_UPDATE_CHECK=1` to turn that off.

**Troubleshooting.**

- **`EACCES` on `npm install -g`** — npm cannot write to its global folder. Never fix this with `sudo`. Use a Node you own (for example through [nvm](https://github.com/nvm-sh/nvm)), or point npm at a folder in your home: `npm config set prefix ~/.npm-global`, then add `~/.npm-global/bin` to your `PATH`.
- **nvm** — a global install belongs to one Node version. After switching versions, run `npm install -g artisign` and `artisign setup` again.
- **pnpm, bun or yarn** — install with `pnpm add -g artisign`, `bun add -g artisign` or `yarn global add artisign`; update with the same command and `@latest` (`artisign update` only *prints* that command for these installs, it does not run it). Then run `artisign setup` to connect your AI tool and re-pin its entries.

**Screenshots.** `get_screenshot` and `inspect_node` render in a real browser — one that is already on your machine. artisign finds Chrome, Edge, Brave, Chromium or Firefox by itself (in that order) and drives it headless through the browser's own remote protocol: the Chrome DevTools Protocol for the Chromium family, WebDriver BiDi for Firefox. Nothing to install, no Playwright, no browser download.

- **Pick a browser explicitly** with `ARTISIGN_BROWSER=/path/to/browser` in the environment of the process that runs the daemon. The name decides the protocol: a path containing `firefox` is driven over BiDi, anything else over CDP.
- **Cross-browser check.** Both tools take an optional `browser` input (`"chrome"`, `"edge"`, `"brave"`, `"chromium"`, `"firefox"`), and every result names the browser and version that rendered it — so an agent can check the same screen in a second installed browser before calling it done.
- **Each launch uses a fresh, throwaway profile** in `~/artisign-browser-profiles/`, removed when the browser closes. It lives under your home directory, not `/tmp`, because a Snap- or Flatpak-packaged Firefox cannot see `/tmp`.
- **No browser installed** (a bare server or container): both tools fail with the fix in the error message; every other tool works without one. Installing `chromium` or `firefox-esr` from the distribution's packages is enough.

**Privacy.** artisign collects nothing — no telemetry, no account, no server beyond the local one it runs. These requests reach the network, none of them about you, and that is the complete list: the update check (at most once a day) asks `registry.npmjs.org` for the latest version and sends nothing else; `artisign update` runs `npm`, and the `npx` in your AI tool's entry fetches the pinned version from npm, both talking to the npm registry; and the first render of a project in each artisign run (and again when its typography tokens change) fetches the font families named in your tokens — plus the Material Symbols Rounded icon font, always (a copy shipped with the package is the fallback when that fails) — from Google Fonts, then caches them locally (see [Fonts & icons](#fonts--icons)). A remote `https://` URL that a screen's own HTML references (an image, a stylesheet) is loaded by the browser that renders it, like any web page. Everything else stays on `127.0.0.1`.

### Windows support

`package.json` lists `win32` in `os`. What is tested: CI runs the four quality gates on a `windows-latest` runner (Windows Server, Node 24) and the screenshot and inspect-node tests with Edge and with Firefox on that runner. A manual smoke test passed on Windows 11 Pro 25H2 (build 26200) with Node 26 and Edge 158: install from a packed build, `artisign start`, `artisign setup` for Claude Code, `write_html` + `get_screenshot` with Edge, auto-commit with Git for Windows, and `artisign stop` (lock removed, no stray processes). Git for Windows is optional: it is only needed for the automatic commit of each write; without it artisign skips the commit and everything else works. Claude Code is verified on Windows; the other setup clients are not verified there yet. In Windows PowerShell with the default execution policy, npm's `artisign.ps1` shim is blocked — run `artisign.cmd …` instead, or allow local scripts with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

## Quickstart

`artisign` on its own is `artisign start`. It starts the background process, opens `http://127.0.0.1:<port>/` in your browser once it is healthy — also when it was already running — and, the first time, offers (once, in a terminal and outside CI) to connect the AI tools it finds. Answering no is remembered; `artisign setup` works any time. Pass `--no-open` (or set `ARTISIGN_NO_OPEN=1`) to skip the browser; it is skipped anyway when `CI` is set or stdout is not a terminal, and when no browser can be opened the URL is printed and that is all. `serve`, `mcp`, `status`, `stop` and `init` never open a browser.

Then ask your AI tool for a project. Or do it yourself:

```bash
artisign init ./my-project    # scaffold an empty project
artisign start ./my-project   # start (or reuse) the background process with it open
artisign status               # pid, port, open projects
```

The remaining commands, for reference — this block is a catalogue, not a sequence:

```bash
artisign serve ./my-project   # foreground (development); opens the project on start
artisign stop                 # stop the background process
artisign help [command]       # also: artisign <command> --help
```

artisign is **multi-project**: one process on `127.0.0.1:4711` holds several projects open at once. Open or create projects from the browser UI (the project button in the topbar leads to the workspace), or let agents address any project by name or path in the `project` input of each tool call — `list_projects` shows the names. No restart when you switch.

## Advanced

**Connecting an AI tool.** `artisign setup` connects Claude Code, Claude Desktop, Cursor, Codex CLI, VS Code and opencode. For each one it finds, it asks, then writes a user-level entry named `artisign` that runs `npx -y artisign@<version> mcp`, pinned to the version that ran setup; other entries and settings are left untouched. Claude Code is driven through its own `claude mcp` CLI and Codex CLI through `codex mcp add/remove` (it honours `CODEX_HOME`) when those are on your `PATH`; GUI clients (Claude Desktop, Cursor, VS Code) get the `npx` found on your `PATH`, as an absolute path, because they do not inherit your shell's. A config file that holds comments or trailing commas is never rewritten — setup prints the entry to add by hand instead — and a symlinked config is written through. `--yes` connects every tool found without asking (the only way to run without a terminal); `artisign setup --remove` removes exactly the `artisign` entries. Run it again after an update to re-pin (`artisign update` does so for you). Quit and reopen the AI tool after setup, so it picks up the entry.

**The artisign skill.** After the connection step, `artisign setup` offers (`Install the artisign skill for <tool>? [Y/n/r]`, `r` prints it first) to install a short agent skill, `SKILL.md`, that tells the AI tool how to design well with artisign: design system first, tag every screen, look at every write. Two task skills come with it: [`artisign-use-cases`](skills/artisign-use-cases/SKILL.md) (write use cases and journeys with the plan analysis) and [`artisign-validate-app`](skills/artisign-validate-app/SKILL.md) (check a running app against the plan). They are installed only as `<skills folder>/<skill name>/SKILL.md`, into the user-level skills folder of each tool that has one: `~/.claude/skills` (Claude Code), `~/.agents/skills` (Codex CLI), `~/.cursor/skills` (Cursor), `~/.config/opencode/skills` (opencode), `~/.copilot/skills` (VS Code). Cursor, opencode and VS Code also read `~/.agents/skills` (and partly `~/.claude/skills`), so a tool can list the skill twice; same name, same content, and `update` and `--remove` handle every copy. Read the design skill any time with `artisign skill`, all of them with `r` at the question; `artisign setup --skill` runs only this step, `--yes` installs without asking (and is needed without a terminal). A skill you edited counts as outdated and is replaced on the next install. `artisign update` refreshes skills that are already installed and installs none that are not; `artisign setup --remove` removes the three skill folders along with the entries (`--remove --skill`: only the skills).

**Manual entry.** If you don't run setup, add the same stdio server to your AI tool by hand, pinned to the version you installed (`artisign --version`). A terminal client (Claude Code, Codex CLI, opencode) can use plain `npx`:

```bash
claude mcp add --scope user --transport stdio artisign -- npx -y artisign@<version> mcp
```

A GUI client (Claude Desktop, Cursor, VS Code) does not inherit your shell's `PATH`, so give it the absolute path of your `npx` (`which npx`) and a `PATH` that starts with its directory — this is what setup writes. For Claude Desktop, in `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS):

```json
{
  "mcpServers": {
    "artisign": {
      "command": "/opt/homebrew/bin/npx",
      "args": ["-y", "artisign@<version>", "mcp"],
      "env": { "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" }
    }
  }
}
```

Replace `/opt/homebrew/bin` with the directory `which npx` shows. Quit and reopen the client afterwards.

`artisign mcp` is a stdio bridge: it forwards every MCP message to the running background process and starts it if it is not running, so it is the same backend whichever client connects. It takes no project directory — the project is named in each tool call.

**Naming the agent.** Every `artisign mcp` process mints one id when it starts and sends it with each request, so the preview can show one avatar per connected agent. The name next to it is the `ARTISIGN_AGENT` environment variable of that entry, or the MCP client's name when it is not set:

```json
{
  "mcpServers": {
    "artisign": {
      "command": "npx",
      "args": ["-y", "artisign@<version>", "mcp"],
      "env": { "ARTISIGN_AGENT": "designer" }
    }
  }
}
```

A client that connects to `http://127.0.0.1:<port>/mcp` directly, without the bridge, can send the name as a header (`"headers": { "x-artisign-agent": "designer" }`); it gets a name but no id. Names are limited to 64 printable ASCII characters. A subagent that refers to the `artisign` server by name shares its parent's bridge and shows up as the parent; to give a subagent its own avatar, define the server inline in its `mcpServers` with its own `ARTISIGN_AGENT`.

**State and ports.** The port comes from `~/.artisign/config.json` or `--port N` on `start` and `serve` (a `settings.port` in a project's `artisign.json` is deprecated and ignored). Daemon-level state — that config plus the `daemon.lock` holding the running pid and port — lives in `~/.artisign`. Set `ARTISIGN_HOME` to move it somewhere else; that, together with `--port`, is what lets a second daemon run fully isolated from the first, which is worth doing before you try anything destructive against projects you care about.

**Just trying it.** `npx artisign` runs it once without installing.

## The 38 tools

Every tool except `list_projects`, `init_project`, `get_guide` and the six workspace tools takes a required `project` input: a known project's name (as `list_projects` returns it) or an absolute path to a project folder. There is no implicit "current project" for agents.

| Bucket | Tool | Does |
|---|---|---|
| Reads | `get_guide` | The design methodology guide (`docs/agent-guide.md`), on demand. |
| Reads | `get_project` | Screen list, design-system pointer, counts. Tiered, cold-start read; `tree` also carries each screen's `viewport` (`{ width, height, declared }` — the frame it renders at, 390×844 when the root declares no px width) and each variant screen's `variant_of`/`variant_kind`. |
| Reads | `get_screen` | One screen with comment/flow indicators. Tiered + field selection; `full` adds its direct `variants` and `reached_from`. |
| Reads | `get_node` | Subtree of one node, addressed as `<screen>.<node-id>`. Tiered + field selection. |
| Reads | `get_design_system` | Tokens, components (with variants and the default variant's slot names), and patterns. `tree` carries every token value, grouped by bucket. |
| Reads | `find_nodes` | Where-query across screens (style ref, component ref, variant, comments, text, flow). |
| Reads | `list_comments` | Open/resolved comments on screens, mockup variants and use-case cards, filtered by screen, mockup, variant, use case, card type (`kind`) or node. |
| Reads | `get_mockup` | A mockup's variants — raw HTML, outside the ref model. |
| Writes | `write_html` | Create or fully replace a screen from augmented HTML. |
| Writes | `patch_html` | Surgical patch by node ref or CSS selector: replace, insert, delete, set attr. |
| Writes | `update_refs` | Change a node's token/component/variant bindings without a full HTML parse. |
| Writes | `set_tokens` | Design-system token mutation — one call re-resolves every bound screen. |
| Writes | `set_flow` | Set or clear the click flow of a screen node or a component definition node. |
| Writes | `set_meta` | Screen notes/tags and `variant_of`/`variant_kind`/`flow_role`, design-system idea/decisions, component/pattern usage, a tag's own notes — the handoff contract. |
| Writes | `write_mockup` | Create or revise one variant of a mockup — raw HTML, outside the design system. |
| Writes | `set_board_state` | Read or mutate the Board's shared filter, pinned screens and expanded variant clusters — daemon memory only. |
| Lifecycle | `list_projects` | Every project the daemon has opened or created, as `{ name, root, open }`; works with no project open. |
| Lifecycle | `init_project` | Scaffold a project directory: empty or from HTML. Returns `project`, the name to pass in later calls. |
| Lifecycle | `import_html` | Incremental HTML ingest into an existing project, with content-hash dedup. |
| Lifecycle | `promote_to_system` | Lift an inline value or a repeated element into a token, component, or pattern. |
| Lifecycle | `promote_mockup` | Copy a chosen mockup variant into a new, design-system-bound screen (the mockup stays). |
| Lifecycle | `delete_entity` | Delete a screen, component, pattern, or mockup; refuses a component still referenced by a screen, and a screen that still has variants (`has_variants`) unless `cascade: true` deletes the whole subtree. |
| Workspace | `list_repos` | The workspace's repositories (`last_fetched_at`: when they were last fetched, null if never) with their open worktrees (`dirty`, `changes`: the number of uncommitted files, `ahead`, `behind`); with `repo` also every local and remote branch and each worktree's Artisign projects, `fetch: true` fetches first; `recent: N` answers instead with the N branches changed last across repositories, each with its time, state and what it changes (also branches without a worktree, read from commits). |
| Workspace | `clone_repo` | Clones an https or ssh repository into the workspace and opens its default branch in a worktree. |
| Workspace | `open_branch` | Opens a branch in its own worktree (for external repositories too, below the workspace root); `create: true` starts a new branch from `base` (default: the remote's default branch). |
| Workspace | `commit_branch` | Commits every change in a branch's worktree with the given message. |
| Workspace | `get_branch_diff` | A branch's changed files — uncommitted (incl. untracked) and ahead of origin — with status, old path and line counts; `pushed: true` adds what was pushed and is not in the default branch; `path` adds that file's unified diff (64 KiB cap, binary flagged); `compare: "default"` lists the net changes against the default branch as screens, components, patterns, tokens, mockups and use cases, each with the time it was last changed. Read-only; works on external repositories. |
| Workspace | `push_branch` | Pushes one branch fast-forward to `origin`; refuses the default branch, `main`, `master` and commits touching `.github/`. |
| Comments | `reply_comment`, `create_comment` | Answer, resolve, reopen or re-anchor a thread; start a thread on a screen, mockup or use-case card node. |
| Visual review | `get_screenshot` | Screenshots a rendered screen (or one node), or one mockup variant, as a PNG — the write → screenshot → adjust loop. |
| Visual review | `inspect_node` | Computed box and styles of one node as text — cheaper than vision for geometry questions. |

### Use cases

Specs that coding agents write and read: **use case specs**, an optional `usecases/` folder with personas, data objects and use cases whose steps map onto screens and elements (a use case spec describes a flow a user goes through, not a purpose). A project without it behaves exactly as before. These six tools and eleven extra `delete_entity` kinds are listed below. The preview shows them in a fourth tab, **Use Cases**, where people can also create, edit and delete the same data. A **journey** puts use cases in the order one persona experiences them. Open **Analysis** to spot gaps and see which cases share screens or pass data to each other. Once the app is built, your agent can check it against the plan with Artisign Capture or a browser and record the result of each step.

Optionally a use case plays in a **world model**, so the spec says who and what is there and what the case starts from, not only what the screen does. A library example: a *main entity* is a thing with identity that relates to a persona or another entity (a book copy held by a branch); a *constellation* is one fixed starting world (a member, a branch library and a copy, joined by `member-of` and `held-by` relationships that hold before the case starts; `borrows` would be its result); a *property state* is a value at the start of a case (`copy-0042.status = "available"`). A use case adds a `trigger` (an action of a persona, with `via` for the interface, or a state or point in time), a starting `state` (`copy-0042.status = "available"`), and **branches**: alternative paths that fork after a main-flow step, or before the first one, when conditions hold (`member-ana.open-loans` is at least 5) and either rejoin the flow or end the case. Variants can change the constellations, the state and the branches too. artisign stores, resolves, validates and shows states and conditions; it never evaluates them. World problems (an unknown participant, an entity acting as a persona, a participant outside the case's constellations, conflicting traits) come back as warnings and never block a write. Nothing new is needed in the tool list: `set_use_cases` takes `entities`, `relationship_types` and `constellations`, `get_use_case` returns the world of one case, and `list_use_cases` filters by `constellation` and `entity`. The Use Cases tab has read views and editors for it.

| Bucket | Tool | Does |
|---|---|---|
| Reads | `list_use_cases` | Use cases filtered by group prefix, persona, screen, node, tag, status, text, variants, constellation or entity; sorted, paged, with facet counts. `include` adds the personas, dimensions, data objects or journeys with their stages. |
| Reads | `get_use_case` | One-call bundle for a coding agent: the (variant-resolved) use case, its personas, data objects and the mapped screens with their nodes, plus its world (entities, constellations, relationship types) and journey visits when it has them. |
| Reads | `analyze` | Computed analysis of the use-case plan: gaps and contradictions, for example a persona no use case names or data that is read but never created, and what cannot be checked for lack of data. Also the context of a case or screen, the impact of a proposed change and the steps to check in a built app. Read-only. |
| Reads | `suggest_use_case_variants` | For one use case, the persona-pool trait values (and, for a case with constellations, the constellation-scoped values) no variant covers yet, with variant skeletons to fill in. |
| Writes | `set_use_cases` | Bulk upsert of dimensions, personas, entities, relationship types, constellations, data objects, use cases, stages and journeys; one commit per call, reference problems are warnings (in stages, journeys and validation results they block). Also records acknowledged findings and step results, and answers with the findings the write introduced or resolved. |
| Writes | `generate_personas` | Deterministic generic personas from the dimensions (`pairwise` or `all`), skipping combinations already covered; `target: "constellations"` writes constellation skeletons instead; `dry_run` previews. |
| Lifecycle | `delete_entity` | Also takes the eleven use-case kinds `persona`, `dimension`, `data_object`, `use_case`, `entity`, `constellation`, `relationship_type`, `stage`, `journey`, `acknowledgement` and `validation`. A still-referenced `persona`, `dimension`, `data_object`, `entity`, `constellation`, `relationship_type`, `use_case` (named by a stage) or `stage` (visited by a journey) is refused with `conflict` listing the referrers; it is deleted only with `force: true`, which then warns `dangling_reference`. |

### Workspace

The workspace lets an agent work on a repository's branches without touching anything else on the machine. Each repository is cloned once (a bare clone in `<repo>/.bare`) and every branch gets its own worktree next to it, in a folder named after the branch (`design/login` becomes `design%2Flogin`). The workflow is `list_repos` → `open_branch` (the response lists the branch's Artisign projects; pass a project's path as the `project` input of the design tools) → `commit_branch` → `push_branch`. The preview shows the same thing in the **workspace**, one click from every view (the project button in the top bar, or P): the branches changed last across repositories with their changed screens, commit and push state, one repository's branches with older ones collapsed, a search over all of them and plain folders, with dialogs for clone, new branch, commit and push. One click opens a branch, also one that is only on origin: its folder is created at once. An opened branch starts on a **Changed** tab with what it changed against the default branch (also after commit and push), says in the card's footer what is not committed or not pushed, and its **Review code** adds the files that are pushed and not yet in the default branch.

- **Where.** The workspace root is `workspaceRoot` in `~/.artisign/config.json`, overridden by `ARTISIGN_WORKSPACE`, default `~/artisign-workspace`. It is read once when the daemon starts (`artisign status` prints it), it is not writable through the tools, and it must not be, contain or lie inside `ARTISIGN_HOME`.
- **Credentials.** git runs with your own git setup; artisign stores no credentials and asks for none. `clone_repo` takes `https://` URLs without user info, `ssh://` URLs and `user@host:path`; local paths, `file://`, `http://`, `git://` and `<transport>::` URLs are refused. User info in a URL is never echoed in an error or a log.
- **Pushing.** `push_branch` pushes one branch, fast-forward only. It never pushes the remote's default branch, `main` or `master`, never forces, never pushes tags and refuses commits that touch `.github/`. Every attempt, refused ones included, appends a line to `~/.artisign/push-log.jsonl` (outside the workspace); when that file cannot be written, nothing is pushed.
- **External repositories.** A git checkout outside the workspace that holds an open or known project is listed by `list_repos` as `kind: "external"`; its `repo` is its absolute path (the first `git worktree list` entry, so a main checkout and its linked worktrees are one repository) and `name` is its display name. `open_branch`, `list_repos` (with `fetch: true`), `commit_branch` and `push_branch` work on it under the same rules as above, except that `commit_branch` commits only the changes inside its Artisign project folders; every fetch and push URL of `origin` must be an https or ssh URL without credentials; a repository that cannot be read is skipped with an `external_unreadable` warning. `open_branch` puts the new worktree below the workspace root (`_external/<name>-<hash>/<branch>/`) and leaves your checkout alone: its branch, files and index stay as they are, only the branch and the worktree entry are added to the repository, and hooks from the hooks folder or `core.hooksPath` do not run while the worktree is created. A branch that is already checked out is returned where it is. While the worktree exists, git does not let you check that branch out elsewhere; remove it with `git worktree remove`. artisign never prunes or removes worktrees there and never clones there.
- **Agent presence.** The daemon remembers which agents called artisign over MCP recently (in memory only, nothing is persisted, nothing is scanned: an agent that only uses a shell is invisible). `list_repos` carries them as `agents`: `{agent?, last_at, tool, kind, ok, project, repo, branch, active}`, where `repo`/`branch` come from the latest successful call (the `repo`/`branch` of a workspace tool, or the repository the `project` of a design tool lies in) and `active` means a call within the last 60 seconds. Entries expire after 30 minutes (at most 32). The preview gets changes as an `agents` event on `/events`, at most once per second, with no project open. The identity is self-declared (`ARTISIGN_AGENT`); it is information, never a permission.
- **Errors.** A refusal comes back as `{code, message, reason}`, for example `validation_failed` / `protected_branch`.
- Not part of it: removing worktrees, merge, rebase, reset, pull, deleting branches, tags and submodules.

### The write → screenshot → adjust loop

`get_screenshot` renders a screen (or, given `node`, crops to one element) exactly the way the browser preview does — same parse, same `renderScreen` — and returns a PNG, so an agent can see what a write actually produced instead of only inspecting markup. Typical use: `write_html`/`patch_html`, then `get_screenshot` to review, then adjust.

It renders in a browser already installed on the machine, and the result names which one — see **Screenshots** under [Install](#install) above. Pass `browser` to check the same screen in another installed browser.

`scale` (default `1`) is the screenshot's device scale factor — `1x` is enough for most visual review; go higher only when pixel-level detail matters, since a larger image costs more tokens once it reaches a model.

## An artisign project on disk

```
<project>/
├── artisign.json                 # name, version, settings (autoCommit)
├── design-system/
│   ├── tokens.json               # color / spacing / typography / radius / shadow / motion
│   ├── components/<name>.html    # component + variants
│   └── patterns/<name>.html      # layout + interaction patterns
├── screens/<name>.html           # augmented HTML, one file per screen
├── screens/<name>.meta.json      # notes, tags, and variant_of/variant_kind when the screen is a variant
├── mockups/<name>/mockup.json    # design explorations: variant titles/descriptions, outside the ref model
├── mockups/<name>/<variant>.html # raw HTML per variant, written verbatim
├── assets/                       # local images, referenced as assets/<path>
├── flows.json                    # click routes between screens
├── usecases/                     # optional plan, journeys, acknowledgements and validation results
├── comments.jsonl                # append-only, anchored to node ids
└── .artisign/                    # derived cache, gitignored — safe to delete, rebuilt on next `serve`
```

Screens are augmented HTML — `$name` in `class` is a component ref, `$name` in `style` values is a token ref:

```html
<button id="btn-login" class="$btn-primary" data-variant="hover"
        style="padding-inline: $spacing.md" data-flow-target="dashboard">
  Log in
</button>
```

What an instance contributes is exactly what it writes: the component ref picks
the definition, `data-variant` picks the template, its children fill the slots,
and every other attribute on the element — `style`, extra classes, `href`,
`aria-*`, `data-flow-target` — lands on the expanded root. The instance wins
over the definition on a conflict; `style` and `class` accumulate, with the
instance's declarations last so they win the inline cascade. Only the tag is
the definition's call. The example above therefore renders the hover template
with `padding-inline: 16px` on top of whatever the definition sets.

Everything is human-readable and diffable. With `autoCommit` on (the `init` default), every write op becomes one git commit named after the tool and its target (`write_html: dashboard`, `set_tokens: color.primary`, ...) — that is the audit log. The commit is authored by the git identity on the machine, or by `artisign <noreply@artisign.dev>` when there is none (see [Install](#install)). Every write's result carries the commit as `commit`; when no commit was made, `commit` is `null` and `commit_skipped_reason` says why — `disabled`, `nothing_to_commit`, `nested_repo` (the project sits inside another repo), `operation_in_progress` (the write met an unfinished merge, cherry-pick, revert or rebase) — nothing is staged or committed and the write itself still succeeds — or `git_error: <git's message>`. A write that is skipped this way stays in the working tree and lands in the next commit — which can be another tool's commit or your own merge, cherry-pick or rebase commit. `git am` counts as an unfinished operation too, because it uses `rebase-apply`.

## Browser preview

Served at `http://127.0.0.1:<port>` once the daemon is running — plain ES modules, no build step:

- **Project picker** — switch between open projects in the topbar; open an existing folder or create a new project through an in-app folder browser, which can also make a new folder (no restart needed). With nothing open, only the brand with the "No project" picker and the settings button stay in the top bar, and a floating card offers both actions, the recent projects as links and a ready-made prompt for your AI tool in a copy field ("Create an artisign project in ~/work/acme"). The folder browser is a labelled list of folders (a folder that holds a project carries a Project badge, a folder you just made a Created badge) with Places chips, a breadcrumb path and a New folder row that names what went wrong (name taken, invalid name, no permission).
- **Settings and dialogs** — the gear at the top right opens a floating menu (theme System / Light / Dark, the per-browser switches for Follow the agent by default, Clusters on the Board, Flow arrows on the Board and Tags in the screen list, Connect AI tools with how many of your tools are connected, and the version with its update state and What's New). A newer release shows as a notice under the gear with the `artisign update` command to copy; "Hide for today" dismisses it for that version. Connect AI tools (MCP server and Agent skill tabs with a status per tool, and the SKILL.md reader), What's New, the keyboard shortcuts and the project dialogs are floating dialogs: Escape, the close button or a click on the dimmed page closes them, and focus goes back to where you were. They follow the theme setting.
- **Screens** — a floating, draggable and foldable card on a dotted workspace: a Screens | Mockups switch with counts, a find field (name or tag), a tag toggle and the screen tree, with the open screen alone and centred on the canvas, a zoom pill (− / % / + / Fit) and a slider from 5% to 200% behind the % value. Each row shows the desktop or mobile icon, tag chips with a "+N" overflow and its variant count; variants nest under their parent (overlay and step variants keep their own glyph), expand state, the tag toggle and the card's place are kept per browser, and pinning a group row pins its whole subtree
- **Variant context** — a screen that is a variant, or has variants, shows a breadcrumb above the frame (kind and depth chips, a popover with its siblings, Back to the main screen); the variants themselves are the collapsible tree in the left card
- **Compare** — `Single | Compare · N` in the screen view puts the family's main screen (the locked reference) and 1–3 of its variants side by side in 2–4 columns, with a diff overlay marking nodes added, changed and removed against the reference. Nodes are matched by authored `id` only; below 25 % shared authored ids that column shows no diff, only a banner saying the diff is unavailable
- **Board** — every screen laid out as a cluster on the dotted workspace between the tool bar and the Agent bar, with flow arrows drawn between them, and the left card's shared filter plus any screen pinned onto the board regardless of the filter, so a flow is something you see rather than something you reconstruct. The left card carries what the Board needs: the find field, "N on the board" (one per cluster or screen) with Clear pins, and the list in two groups ("Matches" and "Pinned", or "Pinned" and "All screens" without a filter) with a pin toggle on every row. A screen is a cluster: its label (viewport icon, name, variant count, a pin mark while pinned), the main frame and one thumbnail per variant; a screen on the board only because it is pinned has a dashed outline, and the screen the agent is writing a violet ring and a "Writing" chip. A cluster expands into a row: the main screen (ringed, captioned "default") and its variants side by side at native size with a caption under each, deeper levels as further rows (about 8 tiles per level, then "+N more"), with its Collapse toggle in the header; collapsed, it shows one thumbnail per variant of the family, shaped by that screen's viewport, and Expand on hover; which clusters are open is shared between tabs and agents via `set_board_state`. The zoom pill (5%–200%, Fit all, or Ctrl/Cmd+wheel/pinch to zoom around the cursor) and the tool bar's Board tools (Comments, Show resolved, Flow arrows, Clusters, Collapse all clusters) replace the old Board toolbar. Comments work here as in the Screens view: pins on the tiles and a count chip per screen, the Comments panel lists every thread with its screen (a row brings the tile into view and opens the thread), a pin or chip opens the thread in the same popover (reply, resolve, reopen, @-mention an agent; "Open in Screens" is in its menu), and the Comment tool (C) starts a thread on the element you click in a tile. Inspect (I) outlines the element under the pointer and a click shows it in the Inspect panel, the same as in the Screens view. Both work down to 30 % zoom (below it they say "Zoom in to comment" / "Zoom in to inspect"; pins stay), and one count dot per tile replaces the pins on an overview (below 15 % zoom)
- **Tool bar** — a floating vertical bar between the left card and the screen, top-aligned with the frame (on the Board with the cards): Comment (C), Inspect (I) | Notes (N), Comments (M, with the open-thread count), Flow (F), Design system (D). On the Board it is Comment, Inspect, Comments (M: the Comments panel with the Board's threads, and a "Pins on tiles" switch), Show resolved (Shift+M), Flow arrows (E) | Clusters (G) and Collapse all clusters (Shift+G). Icon-only; a tool's name and key show as a blue tooltip after about two seconds of hover (where the browser has interest invokers; elsewhere the native title), and a tool that does not apply in the current view (a mockup, Compare, no screen open, and on the Board Notes and Design system) is greyed out but stays focusable, with the reason in its tooltip. The grip drags the bar, the chevron (or `\`) folds it; both are kept per browser, and the tool keys keep working while it is folded
- **Right-column panel** — Inspect, Notes, Comments and, while comparing, Compare's Differences open as one floating panel at a time in the right column (grip to drag; cross or Esc closes it, on Differences the cross leaves Compare). Notes shows the screen's own notes plus the notes of the tags it carries, both as Markdown (the tag notes collapsible), and the use cases whose steps map to the screen. Differences gives "N nodes differ from the base" and one row per node with what changed
- **Inspect mode** — the Inspect tool: click an element to outline it on the canvas with its id; the panel shows the selected element's summary, the Layers tree (node ids as an agent addresses them), its Box (size, position), its design-system refs with their resolved values and its font, and — for a variant — the Variant and Also reached from cards
- **Flow mode** — the Flow tool: every element with `data-flow-target` gets an outline, the one under the pointer names the screen it leads to, and a click jumps there
- **Comments on the canvas** — every open thread is a numbered pin on its element (blue human, purple agent, amber when its element is gone); a pin opens the thread in a popover to reply, resolve, re-anchor or delete. The Comment tool (C) starts a thread on the clicked element; the Comments tool lists the screen's threads in the right column (Open | Resolved, detached ones first) and a row opens its pin's popover — the Resolved tab also puts a check pin on every resolved thread. Threads are appended to `comments.jsonl`, picked up by `list_comments` and answered via `reply_comment`
- **Comments on use-case cards** — the Use Cases views take comments too: the Comment tool (C) outlines the card under the pointer with its name and a click starts a thread (case header, step, branch, outcome, persona, dimension, constellation, entity, relationship type, data object); a thread is a pin on the card's top-right corner (a count dot per card below 60 % zoom), the Comments tool lists the open use case's or the pool's threads with each card's name, and a row, a pin or a dot pans and zooms the canvas to the card. Threads whose card is gone are detached and can be moved with Pick card; agents read and answer them with `list_comments` / `reply_comment` and open one with `create_comment`
- **Design System** — token swatches by bucket, every component with every variant rendered side by side
- **Mockup view** — the Mockups tab of the card opens a mockup's variants side by side as frames on the dotted canvas, each under a label with the mockup icon, the variant's letter and "mockup title: variant title" (the variant's description is its tooltip, the comment counts sit next to it); the variant picked in the card's variant tree (a mockup opens on its first) carries a teal ring, in the tree and on the canvas. Comment pins show in every column with one comment mode across them, and the zoom pill scales the whole row. On a mockup only the Comment and Comments tools apply; Inspect, Notes, Flow and Design system are greyed out, and the tool bar lines up with the frames' top
- **Agent bar** — a floating card in the right column: the Live chip (green "Live", a red "Offline" while the live connection is down), the agent's latest activity ("Writing home", "Idle" when nothing happened for a minute), the Follow the agent switch, the Activity feed (the last 50 tool calls, newest first: writes, reads, comments, failed calls, and calls on something that no longer exists; a row that leads somewhere opens it and pauses Follow). The grip drags the card (the place is remembered per browser), the chevron (or `]`) folds it to its head; it folds by itself above an open Inspect, Notes, Comments or Differences panel and comes back when that closes
- **Follow mode** — off by default; the Agent bar's Follow the agent switch (off / on, and "Follow paused" with a Resume button) makes the preview track a live agent session's own MCP tool calls, switching the view/selection to whatever it touches and briefly outlining the affected nodes (solid teal for a read, dashed violet + wash for a write, or a dashed border + "Updated" badge around the whole screen after `write_html`). Human navigation — a screen/tab click or opening comment/inspect mode — pauses it; only Resume (or switching it off and on) un-pauses it
- **Use Cases tab** — a fourth tab for the use-case specs: list, detail, variants, mapping onto screens and elements, world view, personas, dimensions and data objects, with dialogs to create, edit and delete them; each step shows its latest app check
- **Analysis tab** — Journey map, Findings, Coverage, Data objects, Cost and Graph for the whole plan
- Live reload over SSE — any file change on disk shows up in the browser within ~200 ms

## Deterministic render baseline

Every rendered surface — screens pane, Design System variants, and `get_screenshot` — wraps the rendered fragment in the same small baseline document, so what an agent designs is what renders everywhere, pixel for pixel. The guarantee: `box-sizing: border-box` on every element, zero `body` margin, antialiased text. A screen root declared `width: 390px` with padding measures exactly 390px — no implicit UA margin or box-model surprise to account for.

## Fonts & icons

Any font family named in `design-system/tokens.json`'s `typography` bucket (e.g. `"600 24px/1.2 'Plus Jakarta Sans', sans-serif"`) is fetched once from Google Fonts as woff2 and cached under `.artisign/fonts/` — offline-first after the first `serve`. A fetch failure (no network, unknown family) is silent: the render falls back to the system font, it never blocks.

Icons are Material Symbols Rounded, always cached alongside your typography fonts, used via ligature names:

```html
<span class="icon">close</span>
```

Never substitute a Unicode glyph for an icon — the `.icon` class and the ligature name are what make the rendered result deterministic.

## Images

Drop a local image into a project's `assets/` folder (subfolders are fine) and reference it as a project-relative path, `assets/<path>`, in an `src` attribute or a CSS `url()`:

```html
<img src="assets/hero.png">
<div style="background-image: url(assets/icons/logo.svg)"></div>
```

The reference stays portable in the source file. At render time it resolves two ways, the same split webfonts use: a page loaded over HTTP (the preview iframe, `/api/render/*`) gets it rewritten to `/api/assets/<path>?project=<path>` unconditionally, tagged with the project it was rendered from so a subresource request out of an iframe's `srcdoc` still resolves against the right project even with several open at once — a path that doesn't resolve to a file under `assets/` still gets the URL, and 404s there, rather than being checked against the filesystem twice; a headless render with no HTTP base URL (`get_screenshot`, `inspect_node`) gets it inlined as a `data:` URI instead, and there an unresolvable path is left as-is. Either way, the browser's own broken-image handling makes the problem visible rather than the image silently vanishing.

## Repo structure

```
src/cli/            CLI entry point — init, start, stop, status, serve, mcp, setup, update, help
src/daemon/          daemon lifecycle — project registry, global config/lock (~/.artisign)
src/init/            project scaffolding (init) and artisign.json
src/store/           Store interface, FsStore, watcher, atomic writes, git auto-commit
src/model/           HTML parser, canonical ref model, index
src/tools/           the tools (reads, writes, lifecycle, comments, visual review, use cases)
src/mcp/             MCP server (streamable HTTP) and the stdio bridge to it
src/http/            internal JSON API + SSE, consumed by the preview
src/preview/         browser preview — plain ES modules, no build step
design/              the tool's own UI, designed with the tool (see below)
scripts/             one-off dev tooling, not shipped in the npm package
```

## Designed with itself

artisign's own browser preview is designed in artisign. [`design/`](design/) is a real
project in the on-disk format described above — tokens, components, screens, flows — and
it is the source the interface you see at `127.0.0.1:4711` was designed from.

Every token that has a counterpart in the shipped `src/preview/style.css` `:root` block —
all 19 colours, the six spacing steps, `radius.pill` and `shadow.menu` — mirrors it by value
*and* by role name, so those cannot quietly drift apart: change one and the mismatch is
visible in the other. The typography scale and `radius.sm`/`radius.md` have no custom
property behind them, so they are design decisions rather than a mirror. Values with no
counterpart at all stay literal rather than implying a binding that does not exist. Open it
the same way as any other project:

```bash
artisign serve design
```

That makes it the largest worked example in the repo, and the honest answer to whether the
tool is good enough to build with — it built this one.

## Development

```bash
npm install
npm run type-check   # tsc --noEmit
npm run lint         # eslint
npm test             # vitest run
npm run build        # compile src/ to dist/
npm run dev -- serve ./my-project   # run the CLI from source via tsx
./artisign-dev.sh start [dir...]     # build, stop the running artisign, start this checkout in the background
./artisign-dev.sh stop               # stop it (also: status)
```

Only `dist/`, `src/preview/` (minus its test files), `assets/` and the two guide documents in `docs/` ship in the published package — see `files` in `package.json`. `prepack` runs the build automatically before `npm pack`/`npm publish`, so the tarball can't ship a stale `dist/`.

## Documentation

| What | Where |
|---|---|
| Design methodology for agents (normative, served by `get_guide`) | [`docs/agent-guide.md`](docs/agent-guide.md) |
| The same workflow long-form, for humans and skill authors | [`docs/design-workflow-tutorial.md`](docs/design-workflow-tutorial.md) |
| The tool's own UI, designed with the tool | [`design/`](design/) — see [Designed with itself](#designed-with-itself) |

## Issues & security

Bug reports, feature ideas and questions go to the
[issue tracker](https://github.com/artisign/artisign/issues) — pick the matching
template. Vulnerabilities go through private reporting instead, never a public
issue: see [`SECURITY.md`](SECURITY.md). Code contributions are currently not
accepted; [`CONTRIBUTING.md`](CONTRIBUTING.md) explains why and what is welcome.

## License

Copyright (C) 2026 Christian Körbs

artisign is free software: you can redistribute it and/or modify it under the
terms of the GNU Affero General Public License as published by the Free Software
Foundation, version 3.

artisign is distributed in the hope that it will be useful, but WITHOUT ANY
WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
PARTICULAR PURPOSE. See the GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License along
with this program. If not, see <https://www.gnu.org/licenses/>. The full text is
in [`LICENSE`](LICENSE).

Two things the license does not cover:

- **Your designs are yours.** The AGPL covers artisign's own source code, not the
  screens, components, tokens or projects you create with it. Files artisign
  writes into your project folder belong entirely to you.
- **The name is not licensed.** "artisign", its logo and its domains are not part
  of the AGPL grant. Forks may use the code but need their own name.
