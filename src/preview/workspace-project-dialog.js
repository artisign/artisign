// New project from the workspace (CHR-1533, design `workspace-project-dialog` and its variants): one dialog, two places.
// "In a branch" creates a folder inside a branch that has one; "In a folder" creates one without git, with the folder
// browser of the Add folder dialog. The view owns what happens after a success.

import { h, icon, fill } from "./usecases-dom.js";
import { button, field, notice, repoOption, shell } from "./workspace-dialogs.js";
import { createBrowser } from "./project-dialogs.js";
import { folderInBranch, inside, isExternal, parentOf, samePath, shortenHome } from "./workspace-data.js";

const NOT_INSIDE = "Enter a folder inside the branch, such as design.";

/** The folder browser of "In a folder", as in `init-project-dialog` of index.html. */
function folderPanel(nameId) {
  const chip = (quick, iconName, label) => h("button", { type: "button", class: "quick-chip", dataset: { quick }, "aria-pressed": "false" }, icon(iconName), label);
  const hint = h("p", { class: "text-field-hint selection-hint", id: `${nameId}-hint`, "aria-live": "polite" });
  const input = h("input", { type: "text", class: "text-field-input ws-mono", id: nameId, placeholder: "my-new-project", autocomplete: "off", spellcheck: "false", "aria-describedby": hint.id });
  const message = h("p", { class: "text-field-hint ws-field-message is-error", id: `${nameId}-message`, role: "alert", hidden: true });
  const offer = h("div", { class: "ws-dialog-offer", hidden: true });
  const confirm = h("button", { type: "button", class: "btn-confirm dialog-btn dialog-btn--confirm", disabled: true }, "Create project");
  const cancel = h("button", { type: "button", class: "btn-cancel dialog-btn" }, "Cancel");
  const panel = h(
    "div",
    { class: "ws-project-panel" },
    h("div", { class: "quick-access", role: "group", "aria-label": "Places" }, chip("home", "home", "Home"), chip("workspace", "folder_special", "Workspace"), chip("desktop", "desktop_windows", "Desktop")),
    h("div", { class: "browse-bar" }, h("nav", { class: "breadcrumbs", "aria-label": "Folder path" }, h("ol", { class: "breadcrumb-list" })), h("button", { type: "button", class: "btn-new-folder new-folder-btn", "aria-expanded": "false" }, icon("create_new_folder"), "New folder")),
    h("div", { class: "new-folder-slot" }),
    h("div", { class: "dir-tray" }, h("div", { class: "dir-list", role: "listbox", "aria-label": "Folders", hidden: true }), h("p", { class: "dir-list-empty", hidden: true }, "No subfolders.")),
    h("div", { class: "text-field" }, h("label", { class: "text-field-label", for: nameId }, "Project name"), input, hint, message),
    offer,
    h("p", { class: "dialog-error", role: "alert", hidden: true }),
    h("footer", { class: "float-dialog-foot float-dialog-foot--end ws-panel-foot" }, cancel, confirm),
  );
  return { panel, input, message, offer, confirm };
}

/**
 * @param {{
 *   repos: () => any[],
 *   home: () => string,
 *   workspaceRoot: () => string | null,
 *   readBranches: (repo: string) => Promise<{ ok: true, detail: any, rows: any[] } | { ok: false, message: string }>,
 *   createProject: (dir: string, name: string, options: { git?: boolean }) => Promise<any>,
 *   onCreated: (result: any, watched: boolean) => void,
 *   onOpenExisting: (dir: string) => void,
 *   report: (title: string, message: string) => void,
 * }} cb
 */
export function createProjectDialog(cb) {
  let session = 0;
  let read = 0;
  const s = shell("ws-project-dialog", "New project", "");
  s.subEl.remove();
  s.dialog.removeAttribute("aria-describedby");
  s.foot.remove();

  // ---- In a branch ------------------------------------------------------------
  const repoSelect = h("select", { class: "text-field-input ws-mono" });
  const branchSelect = h("select", { class: "text-field-input ws-mono" });
  const folder = h("input", { type: "text", class: "text-field-input ws-mono", autocomplete: "off", spellcheck: "false" });
  const repoField = field("Repository", repoSelect, "");
  const branchField = field("Branch", branchSelect, "");
  const folderField = field("Folder in the branch", folder, "");
  const offer = h("div", { class: "ws-dialog-offer", hidden: true });
  const slot = h("div", { class: "ws-dialog-slot" });
  const create = h("button", { type: "submit", class: "dialog-btn dialog-btn--confirm", disabled: true }, "Create project");
  const branchPanel = h(
    "form",
    { class: "ws-project-panel", novalidate: true },
    repoField.el,
    branchField.el,
    folderField.el,
    offer,
    slot,
    h("footer", { class: "float-dialog-foot float-dialog-foot--end ws-panel-foot" }, button("Cancel", {}, () => s.modal.hide()), create),
  );

  // ---- In a folder ------------------------------------------------------------
  const place = folderPanel("ws-project-name");
  place.panel.id = "ws-project-folder-panel";
  branchPanel.id = "ws-project-branch-panel";

  const tab = (id, label, panel) => h("button", { type: "button", class: "seg-tab", id, role: "tab", "aria-controls": panel.id }, label);
  const branchTab = tab("ws-project-tab-branch", "In a branch", branchPanel);
  const folderTab = tab("ws-project-tab-folder", "In a folder", place.panel);
  const tabs = h("div", { class: "seg-tabs", role: "tablist", "aria-label": "Where the project is created" }, branchTab, folderTab);
  for (const [panel, label] of [
    [branchPanel, branchTab],
    [place.panel, folderTab],
  ]) {
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", label.id);
  }
  s.body.append(tabs, branchPanel, place.panel);

  let ctx = { repo: "", detail: /** @type {any} */ (null), rows: /** @type {any[]} */ ([]), failed: false };
  let busy = false;
  /** Whether "In a folder" has read its folders in this opening, and where it starts. */
  let browsed = false;
  let start = { path: "", chosen: /** @type {string | null} */ (null) };

  const chosenRow = () => ctx.rows.find((r) => r.branch === branchSelect.value);
  const isCheckout = (row) => !!ctx.detail && isExternal(ctx.detail) && samePath(row.worktree, ctx.detail.repo);

  const sync = () => {
    create.disabled = busy || !chosenRow();
  };

  function clearBranchErrors() {
    folderHint();
    offer.hidden = true;
    fill(offer);
    fill(slot);
  }

  function folderHint() {
    const dir = folderInBranch(folder.value);
    const branch = chosenRow()?.branch;
    folderField.setHint(dir ? `Creates ${dir}/ at the top of ${branch ?? "the branch"}. You commit it with the branch.` : "");
  }

  function branchHint() {
    const row = chosenRow();
    branchField.setHint(row && isCheckout(row) ? `The project is created in your checkout, in ${shortenHome(ctx.detail.repo, cb.home())}.` : "");
  }

  /** The branches that have a folder; preselected is the one changed last that has no artisign project. */
  function fillBranches() {
    const rows = ctx.rows.filter((r) => r.worktree).sort((a, b) => (b.changed_at ?? "").localeCompare(a.changed_at ?? ""));
    // As a click on the row: a folder that was not read shows no project, and nothing is created in it.
    const unread = (r) => r.changed === null && !r.projects?.length;
    const readable = rows.filter((r) => !unread(r));
    const chosen = readable.find((r) => !r.projects?.length) ?? readable[0];
    branchSelect.disabled = !rows.length;
    if (!rows.length) return void fill(branchSelect, h("option", { value: "" }, !ctx.repo ? "Choose a repository first" : ctx.failed ? "Choose a branch" : ctx.detail ? "No branch has a folder yet" : "Reading branches\u2026"));
    fill(
      branchSelect,
      chosen ? null : h("option", { value: "", disabled: true, selected: true }, "Choose a branch"),
      rows.map((r) => h("option", { value: r.branch, selected: r === chosen, disabled: unread(r) }, `${r.branch}${isCheckout(r) ? " (checked out)" : ""}${unread(r) ? " (can't be read)" : ""}`)),
    );
    branchSelect.value = chosen?.branch ?? "";
  }

  async function choose(id) {
    const mine = ++read;
    const at = session;
    ctx = { repo: id, detail: null, rows: [], failed: false };
    repoField.setHint(id ? "" : "For a project outside git, switch to In a folder.");
    fillBranches();
    branchHint();
    clearBranchErrors();
    sync();
    if (!id) return;
    const res = await cb.readBranches(id);
    if (mine !== read || at !== session || !s.dialog.open) return;
    if (res.ok === false) {
      ctx.failed = true;
      fillBranches();
      // The repository may be the only one, preselected: choosing it again is no way to read it again.
      fill(slot, notice("error", "Could not read the repository", res.message, [button("Try again", {}, () => void choose(id))]));
      return;
    }
    ctx = { repo: id, detail: res.detail, rows: res.rows, failed: false };
    fillBranches();
    branchHint();
    folderHint();
    sync();
  }

  repoSelect.addEventListener("change", () => void choose(repoSelect.value));
  branchSelect.addEventListener("change", () => {
    branchHint();
    clearBranchErrors();
    sync();
  });
  folder.addEventListener("input", clearBranchErrors);

  /** Creates the project and reports back: in the dialog while it is the same opening, else to the view. */
  async function createAt(dir, name, options) {
    const mine = session;
    let res;
    try {
      res = await cb.createProject(dir, name, options);
    } catch (err) {
      console.error(err);
      res = { ok: false, message: "Could not reach artisign. Try again." };
    }
    const watched = mine === session && s.dialog.open;
    if (res.ok) {
      if (watched) s.modal.hide();
      cb.onCreated(res, watched);
    } else if (!watched) cb.report("The project could not be created", res.message);
    return { res, watched };
  }

  const openOffer = (container, label, dir) => {
    const open = button([icon("folder_open"), `Open ${label}/`], {}, () => {
      s.modal.hide();
      cb.onOpenExisting(dir);
    });
    fill(container, open);
    container.hidden = false;
  };

  const existsText = (label) => `${label}/ already holds an artisign project. Open it instead, or pick another folder.`;

  branchPanel.addEventListener("submit", async (evt) => {
    evt.preventDefault();
    const row = chosenRow();
    if (busy || !row) return;
    clearBranchErrors();
    const dir = folderInBranch(folder.value);
    if (!dir) {
      folderField.setError(NOT_INSIDE);
      folder.focus();
      return;
    }
    busy = true;
    sync();
    const target = `${row.worktree}/${dir}`;
    const { repo } = ctx;
    const { res, watched } = await createAt(target, "", {});
    if (!watched) return;
    busy = false;
    sync();
    if (res.ok) return;
    // Another repository, branch or folder was chosen meanwhile: the refusal and its Open button belong to the old one.
    if (ctx.repo !== repo || chosenRow()?.worktree !== row.worktree || folderInBranch(folder.value) !== dir) return;
    folderField.setError(res.status === 409 ? existsText(dir) : res.message);
    if (res.status === 409) openOffer(offer, dir, target);
    folder.focus();
  });

  // ---- In a folder ------------------------------------------------------------

  const clearFolderError = () => {
    place.message.hidden = true;
    place.offer.hidden = true;
    fill(place.offer);
    place.input.removeAttribute("aria-invalid");
  };
  place.input.addEventListener("input", clearFolderError);
  place.input.addEventListener("keydown", (evt) => {
    if (evt.key !== "Enter") return;
    evt.preventDefault();
    place.confirm.click();
  });

  const browser = createBrowser(place.panel, {
    mode: "init",
    // The refusal and its Open button belong to the folder that was shown.
    onNavigate: clearFolderError,
    onCancel: () => s.modal.hide(),
    onConfirm: async ({ dir, name }) => {
      clearFolderError();
      // Without git: no repository, no commit now or later (tag note chr-1535).
      const { res } = await createAt(dir, name ?? "", { git: false });
      return res.ok ? { ok: true } : res;
    },
    onFailure: (res, { dir, name }) => {
      if (res.status !== 409) return false;
      place.message.textContent = existsText(name);
      place.message.hidden = false;
      place.input.setAttribute("aria-invalid", "true");
      openOffer(place.offer, name, dir);
      place.input.focus();
      return true;
    },
    describe: ({ parent, shown, repository }) => {
      if (repository) return [`Creates ${shown}. It belongs to the git repository ${repository.name}.`];
      const root = cb.workspaceRoot();
      // Folders lists nothing inside the workspace folder.
      return [root && inside(parent, root) ? `Creates ${shown}.` : `Creates ${shown}. It appears under Folders.`];
    },
  });

  // ---- tabs --------------------------------------------------------------------

  function show(which) {
    const inFolder = which === "folder";
    branchTab.setAttribute("aria-selected", String(!inFolder));
    folderTab.setAttribute("aria-selected", String(inFolder));
    branchTab.tabIndex = inFolder ? -1 : 0;
    folderTab.tabIndex = inFolder ? 0 : -1;
    branchPanel.hidden = inFolder;
    place.panel.hidden = !inFolder;
    if (inFolder && !browsed) {
      browsed = true;
      browser.reset(start.path, start.chosen);
    }
  }
  branchTab.addEventListener("click", () => show("branch"));
  folderTab.addEventListener("click", () => show("folder"));
  tabs.addEventListener("keydown", (evt) => {
    const to = { ArrowLeft: branchTab, ArrowRight: folderTab, Home: branchTab, End: folderTab }[evt.key];
    if (!to) return;
    evt.preventDefault();
    show(to === folderTab ? "folder" : "branch");
    to.focus();
  });

  s.dialog.addEventListener("close", () => {
    session++;
    browser.clear();
  });

  return {
    /** @param {{ repo?: string, folder?: string }} [opts] `repo`: preselected, "In a branch". `folder`: the selected folder, "In a folder". */
    open({ repo = "", folder: chosen } = {}) {
      session++;
      busy = false;
      browsed = false;
      start = chosen ? { path: parentOf(chosen), chosen } : { path: "", chosen: null };
      folder.value = "design";
      fill(repoSelect, repo ? null : h("option", { value: "", disabled: true, selected: true }, "Choose a repository"), cb.repos().map((r) => h("option", { value: r.repo, selected: r.repo === repo }, repoOption(r))));
      if (repo) repoSelect.value = repo;
      clearFolderError();
      repoSelect.toggleAttribute("autofocus", !repo && !chosen);
      folder.toggleAttribute("autofocus", !!repo);
      place.input.toggleAttribute("autofocus", !!chosen);
      show(chosen ? "folder" : "branch");
      s.modal.show();
      void choose(repo);
    },
    element: s.dialog,
  };
}
