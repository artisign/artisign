// Changes mode of the workspace (CHR-1453, design `workspace-view-changes` and its states, ADR-016 §4): the changed files of one
// branch and the diff of the one that is picked. Review changes swaps the branch column for the file list and the detail column
// for the diff; Back returns. Everything comes from `get_branch_diff` (list first, one patch on demand) and nothing is written.
// File names and file content are untrusted text: every string goes into the DOM as text, never as markup.

import { h, icon, fill } from "./usecases-dom.js";
import { captureFocus, handleListArrowKeys, setRovingTabindex } from "./menu-keys.js";
import { callTool } from "./workspace-api.js";
import { notice } from "./workspace-dialogs.js";
import { SECTIONS, STATUS_LABEL, binaryNote, countsOf, countsUnknown, diffProblem, flatRows, pathParts, parsePatch, rowKey, sectionCount, sectionLabel, truncatedNote } from "./workspace-diff.js";
import { countsEl, pathEl, statusChip } from "./workspace-file-dom.js";

const LIST_CAP = 1000;

/**
 * @param {{
 *   colEl: HTMLElement,
 *   diffEl: HTMLElement,
 *   onBack: () => void,
 *   onCommit: () => void,
 *   onPush: () => void,
 * }} options
 */
export function createChangesPanel({ colEl, diffEl, onBack, onCommit, onPush }) {
  const $ = (id) => /** @type {HTMLElement} */ (colEl.querySelector(`#${id}`));
  const listEl = $("ws-file-list");
  const footEl = $("ws-changes-foot");
  const branchEl = $("ws-changes-branch");
  const backBtn = $("ws-changes-back");

  /** @type {{ repo: string, repoLabel: string, branch: string, changes: number, ahead: number, gone?: boolean, defaultBranch?: string, toProject?: boolean } | null} */
  let ctx = null;
  /** @type {"loading" | "ready" | "error"} */ let status = "loading";
  /** @type {any} */ let result = null;
  /** @type {ReturnType<typeof diffProblem> | null} */ let problem = null;
  /** @type {string | null} */ let selected = null;
  /** @type {{ key: string, state: "loading" | "ready" | "error", entry?: any, problem?: any } | null} */ let diff = null;
  /** @type {Map<string, any>} patch answers of this visit, by row key; cleared when the list reloads */
  let cache = new Map();
  /** Whether the list was read with the pushed files; a patch is asked for the same way. */
  let withPushed = true;
  /** @type {string | null} why the pushed files are missing */ let pushedError = null;
  /** @type {string | null} the file that changed back under the view */ let staleName = null;
  let listSeq = 0;
  let diffSeq = 0;

  backBtn.addEventListener("click", () => onBack());

  const rows = () => (result ? flatRows(result) : []);

  // ---- loading ------------------------------------------------------------------------------

  async function load({ keep = false, afterStale = false } = {}) {
    if (!ctx) return;
    const seq = ++listSeq;
    if (!keep) {
      status = "loading";
      result = null;
      selected = null;
      diff = null;
    }
    if (!afterStale) staleName = null;
    cache = new Map();
    render();
    const input = { repo: ctx.repo, branch: ctx.branch };
    let res = await callTool("get_branch_diff", { ...input, pushed: true });
    if (seq !== listSeq) return;
    withPushed = true;
    pushedError = null;
    // git cannot tell what is pushed (ADR-017 §4): the plain list still has what is not committed, and says what it lacks.
    if (!res.ok && res.error.code === "git_error") {
      const reason = res.error.message.split("\n")[0];
      res = await callTool("get_branch_diff", input);
      if (seq !== listSeq) return;
      withPushed = false;
      pushedError = reason;
    }
    if (!res.ok) {
      status = "error";
      problem = diffProblem(res.error, { branch: ctx.branch });
      result = null;
      diff = null;
      render();
      return;
    }
    status = "ready";
    result = res.data;
    const keys = rows().map((r) => r.key);
    if (selected === null || !keys.includes(selected)) selected = keys[0] ?? null;
    render();
    if (selected !== null) void loadDiff(selected, afterStale);
  }

  /** @param {string} key */
  async function loadDiff(key, afterStale = false) {
    const row = rows().find((r) => r.key === key);
    if (!row || !ctx) return;
    const seq = ++diffSeq;
    // A folder has no diff, and a binary file the list already knows needs no call.
    if (row.entry.directory === true || row.entry.binary === true) {
      diff = { key, state: "ready", entry: row.entry };
      renderDiff();
      return;
    }
    const cached = cache.get(key);
    if (cached) {
      diff = { key, state: "ready", entry: cached };
      renderDiff();
      return;
    }
    diff = { key, state: "loading" };
    renderDiff();
    const res = await callTool("get_branch_diff", { repo: ctx.repo, branch: ctx.branch, path: row.entry.path, ...(withPushed ? { pushed: true } : {}) });
    if (seq !== diffSeq) return;
    if (!res.ok) {
      if (res.error.reason === "file_not_changed" && !afterStale) {
        // The file changed under us: the list is out of date, so read it again (once; a second miss is an error, not a loop).
        staleName = pathParts(row.entry).name;
        selected = null;
        await load({ keep: true, afterStale: true });
        return;
      }
      diff = { key, state: "error", problem: diffProblem(res.error, { branch: ctx.branch }) };
      renderDiff();
      return;
    }
    const entry = (res.data[row.section] ?? []).find((e) => e.path === row.entry.path) ?? (res.data[row.section] ?? [])[0];
    if (!entry && !afterStale) {
      staleName = pathParts(row.entry).name;
      selected = null;
      await load({ keep: true, afterStale: true });
      return;
    }
    if (!entry) {
      diff = { key, state: "error", problem: diffProblem({ reason: "file_not_changed" }, { branch: ctx.branch }) };
      renderDiff();
      return;
    }
    if (entry.binary === true) row.entry.binary = true; // an untracked file is only known to be binary once it was read
    cache.set(key, entry);
    diff = { key, state: "ready", entry };
    renderList();
    renderDiff();
  }

  /** @param {string} key */
  function select(key) {
    if (selected === key) return;
    selected = key;
    renderList();
    void loadDiff(key);
  }

  function walk(step) {
    const keys = rows().map((r) => r.key);
    const at = keys.indexOf(selected ?? "");
    const next = keys[at + step];
    if (at === -1 || next === undefined) return;
    select(next);
    [...listEl.querySelectorAll("[data-key]")].find((el) => el.getAttribute("data-key") === next)?.scrollIntoView?.({ block: "nearest" });
  }

  // ---- rendering ----------------------------------------------------------------------------

  function fileRow(section, entry) {
    const key = rowKey(section, entry.path);
    return h(
      "li",
      { role: "none" },
      h("button", { type: "button", class: "ws-file-row", role: "option", "aria-selected": String(key === selected), dataset: { key, section, path: entry.path }, onClick: () => select(key) }, statusChip(entry.status), pathEl(entry), countsEl(entry)),
    );
  }

  function section(name) {
    const entries = result[name];
    if (!entries || entries.length === 0) return null;
    const id = `ws-files-${name}`;
    const commits = name === "ahead" ? (ctx?.ahead ?? null) : name === "pushed" ? (result.pushed_commits ?? null) : null;
    return h(
      "ul",
      { class: "ws-group", role: "group", "aria-labelledby": id },
      h("li", { class: "ws-group-label ws-group-label--split", id, role: "presentation" }, sectionLabel(name, ctx?.defaultBranch), h("span", { class: "ws-group-count" }, sectionCount(entries, commits, name === "pushed" ? ", " : undefined))),
      entries.map((e) => fileRow(name, e)),
    );
  }

  function renderList() {
    listEl.setAttribute("aria-busy", String(status === "loading"));
    if (status === "loading") {
      fill(listEl, h("div", { class: "ws-changes-state" }, h("p", { class: "ws-changes-state-title" }, `Reading the changes of ${ctx?.branch}\u2026`), h("progress", { class: "ws-progress", "aria-label": "Reading the changes" }), h("p", { class: "ws-hint" }, "git compares the branch folder with origin. In a large checkout this takes a few seconds.")));
      return;
    }
    if (status === "error") {
      fill(
        listEl,
        h("div", { class: "ws-changes-state" }, notice("error", problem.title, problem.text), h("div", { class: "ws-actions" }, problem.state === "empty" ? null : h("button", { type: "button", class: "dialog-btn", id: "ws-changes-retry", onClick: () => void load() }, "Try again"), h("button", { type: "button", class: "ws-ghost-btn", id: "ws-changes-error-back", onClick: () => onBack() }, ctx?.toProject ? "Back to the project" : "Back to branches"))),
      );
      return;
    }
    const unknown =
      result.ahead === null
        ? notice("warning", "Commits can't be compared", result.warnings?.[0]?.message.split("\n")[0] ?? "Commits that origin does not have are not listed.")
        : pushedError
          ? notice("warning", "Pushed files can\u2019t be read", pushedError)
          : // Null without a warning: git does not know the default branch, so nothing says what is not in it.
            withPushed && result.pushed === null
            ? notice("warning", "Pushed files can\u2019t be compared", "git doesn\u2019t know which branch of origin is the default one. Files that are already pushed are not listed.")
            : null;
    if (rows().length === 0 && unknown) {
      fill(listEl, h("div", { class: "ws-changes-state" }, unknown));
      return;
    }
    if (rows().length === 0) {
      fill(listEl, h("div", { class: "ws-changes-state" }, h("p", { class: "ws-changes-state-title" }, "No changed files"), h("p", { class: "ws-hint" }, `${ctx?.branch} has no uncommitted changes and no commits that origin or ${ctx?.defaultBranch ?? "main"} does not have.`)));
      return;
    }
    // The rebuild drops the focused row: when focus was in the list, it follows the selection (so J/K/Esc keep working from the keyboard).
    const hadFocus = document.activeElement instanceof Element && listEl.contains(document.activeElement);
    fill(listEl, SECTIONS.map(section), result.truncated ? h("p", { class: "ws-group-empty" }, `Showing the first ${LIST_CAP.toLocaleString("en-US")} changed files.`) : null, unknown ? h("li", { role: "presentation" }, unknown) : null);
    const optionRows = [...listEl.querySelectorAll('[role="option"]')];
    const active = optionRows.find((r) => r.getAttribute("aria-selected") === "true") ?? optionRows[0];
    setRovingTabindex(optionRows, active);
    if (hadFocus) active?.focus();
  }

  function renderFoot() {
    if (!ctx) return;
    fill(
      footEl,
      h("button", { type: "button", class: "dialog-btn", id: "ws-changes-commit", disabled: ctx.changes === 0, onClick: () => onCommit() }, "Commit changes\u2026"),
      h("button", { type: "button", class: "dialog-btn", id: "ws-changes-push", disabled: !ctx.gone && ctx.ahead === 0, onClick: () => onPush() }, ctx.gone ? "Push to origin again\u2026" : ctx.ahead > 0 ? `Push ${ctx.ahead} ${ctx.ahead === 1 ? "commit" : "commits"}\u2026` : "Push\u2026"),
    );
  }

  const placeholder = (text) => h("p", { class: "ws-diff-placeholder" }, text);

  function renderDiff() {
    // The diff is rebuilt on every pick and read: put focus back on the same control (prev/next, the diff body) when it was there.
    const restore = captureFocus(diffEl, "id", () => /** @type {HTMLElement | undefined} */ (diffEl.querySelector("#ws-diff-body") ?? undefined));
    paintDiff();
    restore();
  }

  function paintDiff() {
    if (status === "error") return fill(diffEl, placeholder("No diff to show."));
    if (status === "loading") return fill(diffEl, placeholder("The diff of the file you pick shows here."));
    const row = rows().find((r) => r.key === selected);
    if (!row) return fill(diffEl, placeholder("Pick a file to see what changed."));
    const { entry, section: sectionName } = row;
    const parts = pathParts(entry);
    const keys = rows().map((r) => r.key);
    const at = keys.indexOf(row.key);
    const nav = (id, label, tip, glyph, disabled, step) => h("button", { type: "button", id, class: "float-icon-btn", "aria-label": label, title: tip, "aria-disabled": disabled ? "true" : undefined, onClick: () => !disabled && walk(step) }, icon(glyph));
    const shown = diff?.key === row.key && diff.state === "ready" ? diff.entry : entry;
    fill(
      diffEl,
      h(
        "header",
        { class: "ws-diff-head" },
        h(
          "div",
          { class: "ws-diff-titles" },
          h("span", { class: "ws-diff-section" }, icon({ uncommitted: "edit_note", ahead: "cloud_upload", pushed: "cloud_done" }[sectionName]), sectionLabel(sectionName, ctx?.defaultBranch)),
          h("h2", { class: "ws-diff-path ws-mono", id: "ws-diff-path" }, parts.dir ? h("span", { class: "ws-diff-dir" }, parts.dir) : null, parts.name),
          h("span", { class: "ws-diff-meta" }, statusChip(entry.status), STATUS_LABEL[entry.status], entry.old_path ? h("span", { class: "ws-mono ws-diff-from" }, ` from ${entry.old_path}`) : null, shown.binary === true ? " \u00b7 binary" : countsOf(shown).kind === "counts" ? countsEl(shown, "ws-diff-counts") : null),
        ),
        h("div", { class: "ws-diff-nav" }, nav("ws-prev-file", "Previous changed file", "Previous file (K)", "keyboard_arrow_up", at <= 0, -1), nav("ws-next-file", "Next changed file", "Next file (J)", "keyboard_arrow_down", at === keys.length - 1, 1)),
      ),
      staleName ? h("p", { class: "ws-hint ws-diff-stale", role: "status" }, `${staleName} has no changes any more.`) : null,
      diffBody(row, shown),
    );
  }

  function diffBody(row, shown) {
    const { entry, section: sectionName } = row;
    const name = pathParts(entry).name;
    if (diff?.key !== row.key || diff.state === "loading") return h("div", { class: "ws-diff-body is-state", id: "ws-diff-body", tabindex: "-1", "aria-busy": "true" }, h("progress", { class: "ws-progress", "aria-label": "Reading the diff" }));
    if (diff.state === "error") return h("div", { class: "ws-diff-body is-state", id: "ws-diff-body", tabindex: "-1" }, notice("error", diff.problem.title, diff.problem.text));
    if (entry.directory === true) return h("div", { class: "ws-diff-body is-state", id: "ws-diff-body", tabindex: "-1" }, stateBlock("folder", `${name} is a folder with its own git repository`, "artisign lists it but does not look inside."));
    if (shown.binary === true) return h("div", { class: "ws-diff-body is-state", id: "ws-diff-body", tabindex: "-1" }, stateBlock("image", `${name} is a binary file`, binaryNote(entry, sectionName, ctx.branch)));
    if (!shown.patch && countsUnknown(shown)) return h("div", { class: "ws-diff-body is-state", id: "ws-diff-body", tabindex: "-1" }, stateBlock("difference", `The line changes of ${name} can\u2019t be read`, "git can\u2019t show them in this checkout, for example when parts of the repository were never downloaded."));
    const lines = parsePatch(shown.patch ?? "");
    const body = h("div", { class: "ws-diff-body", id: "ws-diff-body", role: "region", tabindex: "0", "aria-label": `Diff of ${entry.path}` });
    if (lines.length === 0) {
      fill(body, h("div", { class: "ws-diff-state" }, stateBlock("difference", "No line changes to show", `${entry.status === "renamed" ? "The file was renamed" : "Only the file mode changed"}, its content is the same.`)));
      return body;
    }
    fill(
      body,
      lines.map(diffLine),
      shown.patch_truncated ? h("div", { class: "ws-diff-notice" }, notice("warning", "Only the first 64 KiB of this diff are shown", truncatedNote(shown, sectionName))) : null,
    );
    return body;
  }

  function stateBlock(glyph, title, text) {
    return h("div", { class: "ws-diff-state" }, icon(glyph, "ws-diff-state-icon"), h("strong", null, title), h("span", null, text));
  }

  const MARK = { added: "+", removed: "\u2212", context: "", hunk: "", note: "" };
  function diffLine(line) {
    if (line.type === "hunk") return h("div", { class: "ws-diff-line", dataset: { type: "hunk" } }, h("span", { class: "ws-diff-gap", "aria-hidden": "true" }, "\u22ef"), h("span", { class: "ws-diff-code" }, line.text));
    return h(
      "div",
      { class: "ws-diff-line", dataset: { type: line.type } },
      h("span", { class: "ws-diff-no" }, line.old ?? ""),
      h("span", { class: "ws-diff-no" }, line.new ?? ""),
      h("span", { class: "ws-diff-mark", "aria-hidden": "true" }, MARK[line.type]),
      h("span", { class: "ws-diff-code" }, line.text),
    );
  }

  function render() {
    if (!ctx) return;
    branchEl.textContent = ctx.branch;
    branchEl.dataset.tooltip = `${ctx.repoLabel}, ${ctx.branch}`;
    const back = ctx.toProject ? "Back to the project" : `Back to the branches of ${ctx.repoLabel}`;
    backBtn.setAttribute("aria-label", back);
    backBtn.dataset.tooltip = ctx.toProject ? back : "Back to branches";
    listEl.setAttribute("aria-label", `Changed files of ${ctx.branch}`);
    renderList();
    renderFoot();
    renderDiff();
  }

  listEl.addEventListener("keydown", (evt) => handleListArrowKeys(evt, [...listEl.querySelectorAll('[role="option"]')], { wrap: false }));

  return {
    /** @param {{ repo: string, repoLabel: string, branch: string, changes: number, ahead: number, gone?: boolean, defaultBranch?: string, toProject?: boolean }} next */
    open(next) {
      ctx = next;
      void load();
    },
    /** Reads the list again (after a commit or a push), keeping the picked file when it is still there. */
    reload() {
      return load({ keep: true });
    },
    /** @param {{ changes?: number, ahead?: number, gone?: boolean, repoLabel?: string, defaultBranch?: string }} counts */
    setCounts(counts) {
      if (!ctx) return;
      const renamed = (counts.defaultBranch && counts.defaultBranch !== ctx.defaultBranch) || (counts.repoLabel && counts.repoLabel !== ctx.repoLabel);
      ctx = { ...ctx, ...counts };
      if (renamed) render();
      else renderFoot();
    },
    close() {
      ctx = null;
      listSeq++;
      diffSeq++;
      result = null;
      selected = null;
      diff = null;
      cache = new Map();
    },
    isOpen: () => ctx !== null,
    /** J / K walk the files. @returns {boolean} whether the key was taken */
    handleKey(evt) {
      if (!ctx || evt.defaultPrevented || evt.ctrlKey || evt.metaKey || evt.altKey) return false;
      const target = /** @type {HTMLElement} */ (evt.target);
      if (target.closest?.("input, textarea, select, dialog")) return false;
      if (evt.key === "j") walk(1);
      else if (evt.key === "k") walk(-1);
      else return false;
      evt.preventDefault();
      return true;
    },
  };
}
