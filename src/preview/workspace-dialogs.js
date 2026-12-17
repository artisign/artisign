// The four dialogs of the Open view (CHR-1412): Clone, New branch, Commit, Push. Native <dialog> + showModal() in the float-dialog look (float-dialog.js); every call goes through workspace-api.js and every failure is mapped to its state by workspace-data.js. The view owns what happens after a success (callbacks).

import { h, icon, fill } from "./usecases-dom.js";
import { createModal } from "./float-dialog.js";
import { callTool } from "./workspace-api.js";
import { branchFolder, branchProblem, cloneFolderName, cloneProblem, commitProblem, pushProblem } from "./workspace-data.js";

const NOTICE_ICONS = { error: "error", warning: "warning", success: "check_circle" };

/**
 * An inline notice (design `inline-notice`).
 * @param {"error" | "warning" | "success"} variant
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
 * @param {{ workspaceRoot: () => string | null, onCloned: (result: any) => void, onBranchCreated: (result: any, repo: string) => void, onCommitted: () => void, onPushed: () => void, onReload: (repo?: string) => void, onRootInvalid: (message: string) => void }} cb
 */
export function createWorkspaceDialogs(cb) {
  return { clone: createClone(cb), branch: createBranch(cb), commit: createCommit(cb), push: createPush(cb) };
}

function createClone(cb) {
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
    const res = await callTool("clone_repo", input);
    busy = false;
    progress.hidden = true;
    clone.textContent = "Clone";
    sync();
    if (res.ok) {
      s.modal.hide();
      cb.onCloned(res.data);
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

function createBranch(cb) {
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
    const res = await callTool("open_branch", input);
    busy = false;
    sync();
    if (res.ok) {
      s.modal.hide();
      cb.onBranchCreated(res.data, ctx.repo);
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
    /** @param {{ repo: string, branches: string[], defaultBranch: string | null }} opts */
    open({ repo, branches, defaultBranch }) {
      ctx = { repo, defaultBranch };
      branch.value = "";
      fill(slot);
      fill(base, ...branches.map((b) => h("option", { value: b, selected: b === defaultBranch }, b === defaultBranch ? `${b} (default branch)` : b)));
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

function createCommit(cb) {
  const s = shell("ws-commit-dialog", "Commit changes", "Commits every change in this branch's folder.");
  const message = h("textarea", { class: "text-field-input ws-textarea", rows: "3", placeholder: "Describe what changed", autofocus: true });
  const messageField = field("Commit message", message, "");
  const slot = h("div", { class: "ws-dialog-slot" });
  const info = h("div");
  s.body.append(info, messageField.el, slot);
  const commit = button("Commit", { confirm: true, disabled: true }, () => void run());
  const cancel = button("Cancel", {}, () => s.modal.hide());
  s.foot.append(cancel, commit);
  let ctx = { repo: "", branch: "", changes: 0, ahead: 0 };
  let busy = false;
  const sync = () => {
    commit.disabled = busy || message.value.trim() === "";
  };
  message.addEventListener("input", sync);

  async function run() {
    busy = true;
    sync();
    const res = await callTool("commit_branch", { repo: ctx.repo, branch: ctx.branch, message: message.value.trim() });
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
      fill(slot, notice("warning", "Nothing to commit", "This folder has no changes since the last commit."));
      return;
    }
    const files = res.data.files.length;
    fill(
      slot,
      notice("success", `Committed ${res.data.sha.slice(0, 7)}`, `${files} ${files === 1 ? "file" : "files"} in ${ctx.branch}. The commit is local until you push it.`, [button("Push…", {}, () => {
        s.modal.hide();
        ctx.onPush?.();
      })]),
    );
  }

  return {
    /** @param {{ repo: string, branch: string, changes: number, onPush?: () => void }} opts */
    open(opts) {
      ctx = { ahead: 0, ...opts };
      busy = false;
      message.value = "";
      messageField.el.hidden = false;
      commit.hidden = false;
      cancel.textContent = "Cancel";
      fill(slot);
      fill(info, summary([["Repository", opts.repo], ["Branch", h("span", { class: "ws-mono" }, opts.branch)], ["Changes", `${opts.changes} changed ${opts.changes === 1 ? "file" : "files"}`]]));
      sync();
      s.modal.show();
    },
    element: s.dialog,
  };
}

function createPush(cb) {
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
    const res = await callTool("push_branch", { repo: ctx.repo, branch: ctx.branch });
    if (!res.ok) {
      const problem = pushProblem(res.error);
      push.hidden = true;
      cancel.textContent = "Close";
      const actions = problem.state === "protected" ? [button("New branch…", {}, () => {
        s.modal.hide();
        ctx.onNewBranch?.();
      })] : [];
      fill(slot, notice("error", problem.message, undefined, actions));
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
    /** @param {{ repo: string, url: string | null, branch: string, ahead: number, changes: number, onCommit?: () => void, onNewBranch?: () => void }} opts */
    open(opts) {
      ctx = opts;
      push.hidden = false;
      push.disabled = false;
      push.textContent = `Push ${opts.ahead} ${opts.ahead === 1 ? "commit" : "commits"}`;
      cancel.textContent = "Cancel";
      fill(info, summary([["Repository", opts.repo, opts.url ? h("span", { class: "ws-mono ws-summary-url" }, ` ${opts.url}`) : null], ["Branch", h("span", { class: "ws-mono" }, `${opts.branch} → origin/${opts.branch}`)], ["Commits", `${opts.ahead} new ${opts.ahead === 1 ? "commit" : "commits"}`]]));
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
