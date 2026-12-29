// The four dialogs of the workspace (CHR-1412): Clone, New branch, Commit, Push. Native <dialog> + showModal() in the float-dialog look (float-dialog.js); every call goes through workspace-api.js and every failure is mapped to its state by workspace-data.js. The view owns what happens after a success (callbacks).

import { h, icon, fill } from "./usecases-dom.js";
import { createModal } from "./float-dialog.js";
import { callTool } from "./workspace-api.js";
import { branchFolder, branchProblem, cloneFolderName, cloneProblem, commitProblem, pushProblem } from "./workspace-data.js";
import { diffProblem, projectFoldersText, splitForCommit } from "./workspace-diff.js";
import { countsEl, pathEl, statusChip } from "./workspace-file-dom.js";

const NOTICE_ICONS = { error: "error", warning: "warning", success: "check_circle", info: "info" };

/**
 * An inline notice (design `inline-notice`).
 * @param {"error" | "warning" | "success" | "info"} variant
 * @param {string} title
 * @param {string} [text]
 * @param {HTMLElement[]} [actions]
 */
export function notice(variant, title, text, actions = []) {
  return h(
    "div",
    { class: `ws-notice ws-notice--${variant}`, role: variant === "error" ? "alert" : "status" },
    icon(NOTICE_ICONS[variant], "ws-notice-icon"),
    h("div", { class: "ws-notice-body" }, h("strong", { class: "ws-notice-title" }, title), text ? h("span", { class: "ws-notice-text" }, text) : null, actions.length ? h("div", { class: "ws-notice-actions" }, actions) : null),
  );
}

let sequence = 0;

/** A form field: label, control, and a message slot that is wired to the control (`aria-invalid`, `aria-describedby`) only while it shows an error. */
function field(label, control, hint) {
  const id = `ws-field-${++sequence}`;
  control.id = id;
  const message = h("p", { class: "text-field-hint ws-field-message", id: `${id}-message` }, hint ?? "");
  return {
    el: h("div", { class: "text-field" }, h("label", { class: "text-field-label", for: id }, label), control, message),
    control,
    setHint(text) {
      message.textContent = text;
      message.classList.remove("is-error");
      control.removeAttribute("aria-invalid");
      control.removeAttribute("aria-describedby");
    },
    setError(text) {
      message.textContent = text;
      message.classList.add("is-error");
      control.setAttribute("aria-invalid", "true");
      control.setAttribute("aria-describedby", message.id);
    },
  };
}

/** The dialog shell: head (title, sub, close), body, foot. */
function shell(id, title, sub) {
  const titleEl = h("h1", { class: "float-dialog-title", id: `${id}-title` }, title);
  const subEl = h("p", { class: "float-dialog-sub", id: `${id}-sub` }, sub);
  const body = h("div", { class: "float-dialog-body" });
  const foot = h("footer", { class: "float-dialog-foot float-dialog-foot--end" });
  const closeBtn = h("button", { type: "button", class: "dialog-close float-icon-btn", "aria-label": "Close", title: "Close" }, icon("close"));
  const dialog = /** @type {HTMLDialogElement} */ (
    h("dialog", { id, class: "float-dialog project-dialog ws-dialog", "aria-labelledby": `${id}-title`, "aria-describedby": `${id}-sub`, closedby: "any" }, h("header", { class: "float-dialog-head" }, h("div", { class: "float-dialog-titles" }, titleEl, subEl), closeBtn), body, foot)
  );
  document.body.append(dialog);
  const modal = createModal(dialog);
  closeBtn.addEventListener("click", () => modal.hide());
  return { dialog, modal, titleEl, subEl, body, foot };
}

const button = (label, { confirm = false, ...rest } = {}, onClick) => h("button", { type: "button", class: confirm ? "dialog-btn dialog-btn--confirm" : "dialog-btn", ...rest, onClick }, label);

/**
 * @param {{ workspaceRoot: () => string | null, onCloned: (result: any, watched: boolean) => void, onBranchCreated: (result: any, repo: string, watched: boolean) => void, onCommitted: () => void, onPushed: () => void, onReload: (repo?: string) => void, onRootInvalid: (message: string) => void }} cb
 */
export function createWorkspaceDialogs(cb) {
  const problem = createProblem();
  // A failure that answers a dialog closed or reused in the meantime still has to show.
  const report = (title, message) => problem.open(title, message);
  return { clone: createClone(cb, report), branch: createBranch(cb, report), commit: createCommit(cb, report), push: createPush(cb, report), problem };
}

/** Why an action could not start. A dialog of its own: it shows in every mode, also while the workspace is hidden. */
function createProblem() {
  const s = shell("ws-problem-dialog", "", "");
  const slot = h("div", { class: "ws-dialog-slot" });
  s.body.append(slot);
  s.foot.append(button("Close", { autofocus: true }, () => s.modal.hide()));
  return {
    /** @param {string} title @param {string} message */
    open(title, message) {
      s.titleEl.textContent = title;
      fill(slot, notice("error", message.split("\n")[0]));
      s.modal.show();
    },
    element: s.dialog,
  };
}

function createClone(cb, report) {
  let session = 0;
  const s = shell("ws-clone-dialog", "Clone repository", "Copies it into the workspace and opens its default branch.");
  const url = h("input", { type: "text", class: "text-field-input ws-mono", placeholder: "git@github.com:acme/cafe-finder.git", autocomplete: "off", spellcheck: "false", autofocus: true });
  const name = h("input", { type: "text", class: "text-field-input ws-mono", autocomplete: "off", spellcheck: "false" });
  const urlField = field("Repository URL", url, "https:// or ssh address. Git uses the credentials set up on this computer.");
  const nameField = field("Folder name", name, "");
  const progress = h("progress", { class: "ws-progress", "aria-label": "Cloning", hidden: true });
  const slot = h("div", { class: "ws-dialog-slot" });
  s.body.append(urlField.el, nameField.el, progress, slot);
  const cancel = button("Cancel", {}, () => s.modal.hide());
  const clone = button("Clone", { confirm: true, disabled: true }, () => void run());
  s.foot.append(cancel, clone);
  let nameTouched = false;
  let busy = false;

  const proposed = () => cloneFolderName(url.value);
  const folderHint = () => {
    const root = cb.workspaceRoot();
    nameField.setHint(name.value ? `Taken from the URL unless you change it.${root ? ` Lands in ${root}/${name.value}` : ""}` : "");
  };
  const sync = () => {
    clone.disabled = busy || url.value.trim() === "" || name.value.trim() === "";
  };
  url.addEventListener("input", () => {
    if (!nameTouched) name.value = proposed();
    urlField.setHint("https:// or ssh address. Git uses the credentials set up on this computer.");
    fill(slot);
    folderHint();
    sync();
  });
  name.addEventListener("input", () => {
    nameTouched = name.value !== proposed();
    folderHint();
    sync();
  });

  async function run() {
    busy = true;
    fill(slot);
    progress.hidden = false;
    clone.textContent = "Cloning…";
    sync();
    const input = { url: url.value.trim() };
    if (nameTouched) input.name = name.value.trim();
    const mine = session;
    const res = await callTool("clone_repo", input);
    const watched = mine === session && s.dialog.open;
    if (!watched) {
      if (res.ok) return cb.onCloned(res.data, false);
      return report("Could not clone the repository", res.error.message);
    }
    busy = false;
    progress.hidden = true;
    clone.textContent = "Clone";
    sync();
    if (res.ok) {
      s.modal.hide();
      cb.onCloned(res.data, true);
      return;
    }
    const problem = cloneProblem(res.error);
    if (problem.state === "root-invalid") {
      s.modal.hide();
      cb.onRootInvalid(problem.message);
    } else if (problem.field === "url") urlField.setError(problem.message);
    else if (problem.field === "name") nameField.setError(problem.message);
    else fill(slot, notice("error", problem.message, undefined), problem.detail ? h("code", { class: "ws-notice-code" }, problem.detail) : null);
    if (problem.state === "exists") fill(slot);
  }

  return {
    open() {
      session++;
      url.value = "";
      name.value = "";
      nameTouched = false;
      busy = false;
      progress.hidden = true;
      fill(slot);
      urlField.setHint("https:// or ssh address. Git uses the credentials set up on this computer.");
      folderHint();
      sync();
      s.modal.show();
    },
    element: s.dialog,
  };
}

function createBranch(cb, report) {
  let session = 0;
  const s = shell("ws-branch-dialog", "New branch", "Starts a branch in its own folder in the workspace.");
  const branch = h("input", { type: "text", class: "text-field-input ws-mono", placeholder: "design/search-filters", autocomplete: "off", spellcheck: "false", autofocus: true });
  const base = h("select", { class: "text-field-input" });
  const branchField = field("Branch name", branch, "");
  const baseField = field("Start from", base, "");
  const slot = h("div", { class: "ws-dialog-slot" });
  s.body.append(branchField.el, baseField.el, slot);
  const create = button("Create branch", { confirm: true, disabled: true }, () => void run());
  s.foot.append(button("Cancel", {}, () => s.modal.hide()), create);
  let ctx = { repo: "", defaultBranch: null };
  let busy = false;

  const sync = () => {
    create.disabled = busy || branch.value.trim() === "";
  };
  const folderHint = () => branchField.setHint(branch.value ? `Folder: ${cb.workspaceRoot() ?? ""}/${ctx.repo}/${branchFolder(branch.value.trim())}` : "");
  branch.addEventListener("input", () => {
    folderHint();
    baseField.setHint("");
    sync();
  });

  async function run() {
    busy = true;
    sync();
    const name = branch.value.trim();
    const input = { repo: ctx.repo, branch: name, create: true };
    if (base.value && base.value !== ctx.defaultBranch) input.base = base.value;
    const mine = session;
    const repo = ctx.repo;
    const res = await callTool("open_branch", input);
    const watched = mine === session && s.dialog.open;
    if (!watched) {
      if (res.ok) return cb.onBranchCreated(res.data, repo, false);
      return report(`Could not create ${name}`, res.error.message);
    }
    busy = false;
    sync();
    if (res.ok) {
      s.modal.hide();
      cb.onBranchCreated(res.data, ctx.repo, true);
      return;
    }
    const problem = branchProblem(res.error, { branch: name, base: base.value, repo: ctx.repo });
    if (problem.reload) {
      s.modal.hide();
      cb.onReload();
    } else if (problem.field === "branch") branchField.setError(problem.message);
    else if (problem.field === "base") baseField.setError(problem.message);
    else fill(slot, notice("error", problem.message));
  }

  return {
    /** @param {{ repo: string, branches: string[], defaultBranch: string | null, base?: string }} opts `base`: preselected start ("New branch from here…") */
    open({ repo, branches, defaultBranch, base: from = defaultBranch }) {
      session++;
      busy = false;
      ctx = { repo, defaultBranch };
      branch.value = "";
      fill(slot);
      fill(base, ...branches.map((b) => h("option", { value: b, selected: b === from }, b === defaultBranch ? `${b} (default branch)` : b)));
      folderHint();
      baseField.setHint("");
      sync();
      s.modal.show();
    },
    element: s.dialog,
  };
}

/** A read-only summary table of what the dialog acts on. */
function summary(rows) {
  return h("dl", { class: "ws-summary" }, rows.map(([label, ...values]) => h("div", { class: "ws-summary-row" }, h("dt", null, label), h("dd", null, values))));
}

/** The files of one side of the external commit: static rows, same look as the changes list. */
function fileRows(entries, { muted = false } = {}) {
  return h("ul", { class: `ws-commit-files${muted ? " is-muted" : ""}` }, entries.map((e) => h("li", { class: "ws-file-row is-static" }, statusChip(e.status), pathEl(e), countsEl(e))));
}

const fileCount = (n) => `${n.toLocaleString("en-US")} ${n === 1 ? "file" : "files"}`;

/** "src/menu.js, README.md", with the rest counted when there are many. */
function nameList(entries) {
  const names = entries.slice(0, 3).map((e) => e.path);
  return entries.length > 3 ? `${names.join(", ")} and ${entries.length - 3} more` : names.join(", ");
}

function createCommit(cb, report) {
  const s = shell("ws-commit-dialog", "Commit changes", "Commits every change in this branch's folder.");
  const message = h("textarea", { class: "text-field-input ws-textarea", rows: "3", placeholder: "Describe what changed", autofocus: true });
  const messageField = field("Commit message", message, "");
  const slot = h("div", { class: "ws-dialog-slot" });
  const info = h("div");
  const scope = h("div", { class: "ws-commit-scope" });
  s.body.append(info, scope, messageField.el, slot);
  const commit = button("Commit", { confirm: true, disabled: true }, () => (afterCommit ? afterCommit() : void run()));
  const cancel = button("Cancel", {}, () => s.modal.hide());
  s.foot.append(cancel, commit);
  /** @type {any} */
  let ctx = { repo: "", branch: "", changes: 0, ahead: 0 };
  let busy = false;
  let loading = false;
  let included = 0;
  let cut = false;
  /** @type {any[]} */ let outside = [];
  /** @type {(() => void) | null} */ let afterCommit = null;
  let seq = 0;
  const sync = () => {
    commit.disabled = busy || loading || message.value.trim() === "" || (ctx.external && included === 0 && !cut);
  };
  message.addEventListener("input", sync);

  async function run() {
    busy = true;
    sync();
    const mine = seq;
    const name = ctx.branch;
    const res = await callTool("commit_branch", { repo: ctx.repo, branch: ctx.branch, message: message.value.trim() });
    if (mine !== seq || !s.dialog.open) {
      if (res.ok) return cb.onCommitted();
      return report(`Could not commit to ${name}`, commitProblem(res.error).message);
    }
    busy = false;
    if (!res.ok) {
      sync();
      const problem = commitProblem(res.error);
      fill(slot, notice("error", problem.message));
      if (problem.reload) cb.onReload();
      return;
    }
    cb.onCommitted();
    messageField.el.hidden = true;
    commit.hidden = true;
    cancel.textContent = "Close";
    if (res.data.skipped_reason === "nothing_to_commit") {
      fill(slot, ctx.external ? notice("info", "Nothing to commit in the project folders", `${ctx.folders} has no changes since the last commit of ${ctx.branch}. artisign makes no commit.`) : notice("warning", "Nothing to commit", "This folder has no changes since the last commit."));
      return;
    }
    const files = res.data.files.length;
    if (ctx.external) {
      // An external checkout: what was left out is said here, and the next step is the footer's primary button.
      const ahead = (ctx.ahead ?? 0) + 1;
      const left = outside.length > 0 ? ` ${fileCount(outside.length)} outside the project folders ${outside.length === 1 ? "is" : "are"} still uncommitted: ${nameList(outside)}.` : "";
      fill(scope);
      fill(slot, notice("success", `Committed ${fileCount(files)} to ${ctx.branch}`, `The branch now has ${ahead} ${ahead === 1 ? "commit" : "commits"} that ${ahead === 1 ? "is" : "are"} not on origin yet.${left}`, [h("code", { class: "ws-notice-code" }, `${res.data.sha.slice(0, 7)} ${message.value.trim().split("\n")[0]}`)]));
      cancel.textContent = "Done";
      commit.hidden = false;
      commit.disabled = false;
      commit.textContent = `Push ${ahead} ${ahead === 1 ? "commit" : "commits"}\u2026`;
      afterCommit = () => {
        s.modal.hide();
        ctx.onPush?.();
      };
      return;
    }
    fill(
      slot,
      notice("success", `Committed ${res.data.sha.slice(0, 7)}`, `${files} ${files === 1 ? "file" : "files"} in ${ctx.branch}. The commit is local until you push it.`, [button("Push\u2026", {}, () => {
        s.modal.hide();
        ctx.onPush?.();
      })]),
    );
  }

  /** The external checkout commits only its project folders: say which files go in and which stay. */
  async function readScope() {
    const mine = ++seq;
    loading = true;
    fill(scope, h("p", { class: "ws-hint" }, "Reading the changed files\u2026"), h("progress", { class: "ws-progress", "aria-label": "Reading the changed files" }));
    sync();
    const res = await callTool("get_branch_diff", { repo: ctx.repo, branch: ctx.branch });
    if (mine !== seq) return;
    loading = false;
    if (!res.ok) {
      const problem = diffProblem(res.error, { branch: ctx.branch });
      fill(scope, notice("error", problem.title, problem.text));
      messageField.el.hidden = true;
      cancel.textContent = "Close";
      commit.hidden = true;
      return;
    }
    const split = splitForCommit(res.data.uncommitted ?? [], ctx.projectDirs);
    included = split.included.length;
    outside = split.outside;
    const outsideBlock =
      outside.length > 0
        ? [h("div", { class: "ws-commit-head" }, h("span", null, "Not included"), h("span", { class: "ws-commit-count" }, `${fileCount(outside.length)} outside the project folders`)), fileRows(outside, { muted: true }), h("p", { class: "ws-hint" }, "These stay uncommitted in your checkout. Commit them with git when you're ready.")]
        : [];
    // A list cut at the cap may hide files inside the project folders: never conclude "nothing to commit" from it. The server commits the project folders as before.
    cut = res.data.truncated === true;
    if (included === 0 && !cut) {
      // Nothing inside the project folders changed: no message to ask for, nothing to commit.
      messageField.el.hidden = true;
      commit.hidden = true;
      cancel.textContent = "Close";
      fill(scope, notice("info", "Nothing to commit in the project folders", `${ctx.folders} has no changes since the last commit of ${ctx.branch}. artisign makes no commit.`), outsideBlock);
      return;
    }
    commit.textContent = cut ? "Commit changes" : `Commit ${fileCount(included)}`;
    const cutNote = cut ? notice("warning", "The list of changed files is incomplete", `Only the first files are shown. artisign commits every change inside ${ctx.folders}, including the ones not listed.`) : null;
    fill(scope, cutNote, included > 0 ? [h("div", { class: "ws-commit-head" }, h("span", null, "Will be committed"), h("span", { class: "ws-commit-count" }, `${fileCount(included)}${cut ? " listed" : ""} in ${ctx.folders}`)), fileRows(split.included)] : null, outsideBlock);
    sync();
  }

  return {
    /** @param {{ repo: string, branch: string, changes: number, ahead?: number, onPush?: () => void, external?: { path: string, name: string, projectDirs: string[] } }} opts */
    open(opts) {
      const external = opts.external;
      ctx = { ahead: 0, ...opts, external: !!external, projectDirs: external?.projectDirs ?? [], folders: external ? projectFoldersText(external.projectDirs) : "" };
      busy = false;
      loading = false;
      included = 0;
      cut = false;
      outside = [];
      afterCommit = null;
      seq++;
      message.value = "";
      messageField.el.hidden = false;
      commit.hidden = false;
      commit.textContent = "Commit";
      cancel.textContent = "Cancel";
      fill(slot);
      fill(scope);
      s.subEl.textContent = external ? "Saves the changes in the artisign project folders as one commit." : "Commits every change in this branch's folder.";
      messageField.setHint(external ? "Say what changed, in one line. The commit uses the git name and email of the computer artisign runs on." : "");
      fill(info, summary(external ? [["Repository", external.name, h("span", { class: "ws-mono ws-summary-url" }, ` ${external.path}`)], ["Branch", h("span", { class: "ws-mono" }, opts.branch)]] : [["Repository", opts.repo], ["Branch", h("span", { class: "ws-mono" }, opts.branch)], ["Changes", `${opts.changes} changed ${opts.changes === 1 ? "file" : "files"}`]]));
      sync();
      s.modal.show();
      if (external) void readScope();
    },
    element: s.dialog,
  };
}

function createPush(cb, report) {
  let session = 0;
  const s = shell("ws-push-dialog", "Push to origin", "Sends the branch's new commits to origin. Nothing is overwritten.");
  const info = h("div");
  const slot = h("div", { class: "ws-dialog-slot" });
  s.body.append(info, slot);
  const push = button("Push", { confirm: true }, () => void run());
  const cancel = button("Cancel", {}, () => s.modal.hide());
  s.foot.append(cancel, push);
  let ctx = { repo: "", branch: "", ahead: 0, changes: 0, url: null };

  async function run() {
    push.disabled = true;
    const mine = session;
    const name = ctx.branch;
    const res = await callTool("push_branch", { repo: ctx.repo, branch: ctx.branch });
    if (mine !== session || !s.dialog.open) {
      if (res.ok) return cb.onPushed();
      return report(`Could not push ${name}`, pushProblem(res.error).message);
    }
    if (!res.ok) {
      const problem = pushProblem(res.error);
      push.hidden = true;
      cancel.textContent = "Close";
      const actions = problem.state === "protected" ? [button("New branch…", {}, () => {
        s.modal.hide();
        ctx.onNewBranch?.();
      })] : [];
      if (problem.state === "origin") fill(slot, notice("error", problem.title, problem.message, problem.detail ? [h("code", { class: "ws-notice-code" }, problem.detail)] : []));
      else fill(slot, notice("error", problem.message, undefined, actions));
      if (problem.reload) cb.onReload();
      return;
    }
    cb.onPushed();
    push.hidden = true;
    cancel.textContent = "Close";
    const done = res.data.result === "up_to_date" ? notice("success", "Already up to date", "origin already has every commit of this branch.") : notice("success", `Pushed ${res.data.commits} ${res.data.commits === 1 ? "commit" : "commits"}`, `${ctx.branch} is on origin.`);
    const dirty = res.data.warnings?.find((w) => w.kind === "uncommitted_changes");
    fill(slot, done, dirty ? notice("warning", dirty.message[0].toUpperCase() + dirty.message.slice(1)) : null);
  }

  return {
    /** @param {{ repo: string, name?: string, path?: string, url: string | null, branch: string, ahead: number, changes: number, gone?: boolean, onCommit?: () => void, onNewBranch?: () => void }} opts `name` and `path` only for a checkout outside the workspace (`repo` is then its path) */
    open(opts) {
      session++;
      ctx = opts;
      push.hidden = false;
      push.disabled = false;
      // A branch that is gone from origin is created there anew: there is no number of commits to name.
      push.textContent = opts.gone ? "Push" : `Push ${opts.ahead} ${opts.ahead === 1 ? "commit" : "commits"}`;
      cancel.textContent = "Cancel";
      fill(info, summary([["Repository", opts.name ?? opts.repo, opts.path ? h("span", { class: "ws-mono ws-summary-url" }, ` ${opts.path}`) : opts.url ? h("span", { class: "ws-mono ws-summary-url" }, ` ${opts.url}`) : null], ["Branch", h("span", { class: "ws-mono" }, `${opts.branch} → origin/${opts.branch}`)], ...(opts.gone ? [] : [["Commits", `${opts.ahead} new ${opts.ahead === 1 ? "commit" : "commits"}`]])]));
      fill(
        slot,
        opts.changes > 0
          ? notice("warning", `The folder also has ${opts.changes} uncommitted ${opts.changes === 1 ? "change" : "changes"}`, "They are not pushed. Commit them first if they belong in this push.", [button("Commit changes first…", {}, () => {
              s.modal.hide();
              ctx.onCommit?.();
            })])
          : null,
      );
      s.modal.show();
    },
    element: s.dialog,
  };
}
