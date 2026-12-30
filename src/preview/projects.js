// The top bar's project button and the no-project card. Both render off the same `/api/projects` shape ({ active, open, recent }).
// The button names the open project and leads to the workspace in one click (CHR-1521); there is no project menu.

import { captureFocus } from "./menu-keys.js";
import { createCodeField } from "./clipboard.js";

/** The example prompt of the no-project card: an example to copy into an AI tool, not an action. */
const EMPTY_PROMPT = "Create an artisign project in ~/work/acme";

/** @typedef {{ active: string | null, open: { root: string, name: string }[], recent: string[] }} ProjectsState */

/**
 * @param {{
 *   buttonEl: HTMLElement, nameEl: HTMLElement, repoEl: HTMLElement,
 *   backPillEl: HTMLElement, backBtnEl: HTMLElement, backLabelEl: HTMLElement,
 *   noProjectEl: HTMLElement, bodyEl: HTMLElement,
 *   topbarEl: HTMLElement,
 *   emptyRecentListEl: HTMLElement, emptyRecentEl: HTMLElement, emptyPromptEl: HTMLElement, emptyErrorEl: HTMLElement, emptyBtnOpenEl: HTMLElement, emptyBtnInitEl: HTMLElement,
 * }} elements
 * @param {{ onOpenRecent: (dir: string) => Promise<string | null | void> | void, onWorkspace: () => void, onBack: () => void, onInitDialog: () => void, onRender?: () => void }} callbacks
 */
export function createProjectUI(elements, callbacks) {
  const { buttonEl, nameEl, repoEl, backPillEl, backBtnEl, backLabelEl, noProjectEl, bodyEl, topbarEl, emptyRecentListEl, emptyRecentEl, emptyPromptEl, emptyErrorEl, emptyBtnOpenEl, emptyBtnInitEl } = elements;
  const { onOpenRecent, onWorkspace, onBack, onInitDialog, onRender = () => {} } = callbacks;

  /** @type {ProjectsState} */
  let state = { active: null, open: [], recent: [] };
  let inWorkspace = false;
  /** @type {string | null} */ let repoName = null;

  /** In the workspace, or with no project, the button says "Workspace"; else the project and its repository. */
  function renderButton() {
    const project = state.open.find((p) => p.root === state.active);
    nameEl.textContent = project ? project.name : "No project";
    repoEl.textContent = repoName ?? "";
    repoEl.hidden = !repoName;
    const plain = inWorkspace || !project;
    buttonEl.classList.toggle("is-workspace", plain);
    buttonEl.classList.toggle("is-on", inWorkspace);
    if (inWorkspace) buttonEl.setAttribute("aria-current", "page");
    else buttonEl.removeAttribute("aria-current");
    backPillEl.hidden = !inWorkspace || !project;
    backLabelEl.textContent = project ? `Back to ${project.name}` : "";
  }

  /** The button's tooltip and accessible name: both names in full once the project name is cut or the repository is not shown. */
  function describe() {
    const project = state.open.find((p) => p.root === state.active);
    if (inWorkspace || !project) {
      buttonEl.dataset.tooltip = "Workspace";
      buttonEl.removeAttribute("aria-label");
      return;
    }
    const both = repoName ? `${project.name} in ${repoName}` : project.name;
    const cut = buttonEl.classList.contains("is-fit-no-name") || nameEl.scrollWidth > nameEl.clientWidth;
    const repoMissing = !!repoName && repoEl.offsetWidth === 0;
    buttonEl.dataset.tooltip = cut || repoMissing ? `${both}. Workspace` : "Workspace";
    buttonEl.setAttribute("aria-label", `Project ${both}. Open the workspace`);
  }

  let wasEmpty = false;

  function renderEmptyState() {
    const isEmpty = state.active === null;
    const justEmptied = isEmpty && !wasEmpty;
    wasEmpty = isEmpty;
    noProjectEl.hidden = !isEmpty;
    bodyEl.hidden = isEmpty;
    topbarEl.classList.toggle("is-empty", isEmpty); // hides every .project-only topbar element
    if (!isEmpty) {
      emptyErrorEl.hidden = true; // nothing of the empty card outlives it
      return;
    }

    // The card's primary action takes the focus when the card appears (design: autofocus on "Open project…"), unless focus is somewhere useful already. The `autofocus` attribute alone does not: the card is hidden when the page loads.
    if (justEmptied) {
      emptyErrorEl.hidden = true; // a message of an earlier visit to the card does not come back with it
      emptyErrorEl.textContent = "";
    }
    if (justEmptied && (document.activeElement === null || document.activeElement === document.body)) emptyBtnOpenEl.focus();

    // Recent projects: one link row per path (folder icon, the path, a chevron). The section is left out while there are none.
    emptyRecentEl.hidden = state.recent.length === 0;
    // A rebuild must not drop focus that was on a row: it goes to the row of the same path, else to "Open project…".
    const restoreFocus = captureFocus(emptyRecentListEl, "data-key", () => emptyBtnOpenEl);
    emptyRecentListEl.replaceChildren();
    for (const path of state.recent) {
      const item = document.createElement("li");
      const row = document.createElement("button");
      row.type = "button";
      row.className = "empty-recent-row";
      row.dataset.tooltip = path;
      row.dataset.key = path;
      const folder = document.createElement("span");
      folder.className = "empty-recent-icon icon";
      folder.setAttribute("aria-hidden", "true");
      folder.textContent = "folder";
      // The path in one line; a long one gives way in its folders, never in the project's own name.
      const name = document.createElement("span");
      name.className = "empty-recent-name";
      const cut = path.lastIndexOf("/") + 1;
      const dir = document.createElement("span");
      dir.className = "empty-recent-dir";
      dir.textContent = path.slice(0, cut);
      const base = document.createElement("span");
      base.className = "empty-recent-base";
      base.textContent = path.slice(cut);
      name.append(dir, base);
      const chevron = document.createElement("span");
      chevron.className = "empty-recent-go icon";
      chevron.setAttribute("aria-hidden", "true");
      chevron.textContent = "chevron_right";
      row.append(folder, name, chevron);
      // A press opens the project; the row stays off while that runs and a failure is said in the card (never a dead click).
      // `aria-disabled`, not `disabled`: a disabled row would drop the focus the press gave it.
      row.addEventListener("click", async () => {
        if (row.getAttribute("aria-disabled") === "true") return;
        row.setAttribute("aria-disabled", "true");
        emptyErrorEl.hidden = true;
        let message = null;
        try {
          message = (await onOpenRecent(path)) ?? null;
        } catch (err) {
          console.error(err); // the card's line may be hidden by the next render: the console keeps the real cause
          message = err instanceof Error && err.message ? err.message : "Could not open the project. Try again.";
        } finally {
          row.removeAttribute("aria-disabled");
        }
        if (message) {
          emptyErrorEl.textContent = message;
          emptyErrorEl.hidden = false;
        }
      });
      item.append(row);
      emptyRecentListEl.append(item);
    }
    restoreFocus();
  }

  /** @param {ProjectsState} next */
  function render(next) {
    state = next;
    renderButton();
    renderEmptyState();
    onRender();
  }

  buttonEl.addEventListener("click", () => onWorkspace());
  backBtnEl.addEventListener("click", () => onBack());
  emptyPromptEl.replaceChildren(createCodeField(EMPTY_PROMPT, { label: "Copy the example prompt" }));
  emptyBtnOpenEl.addEventListener("click", () => onWorkspace());
  emptyBtnInitEl.addEventListener("click", () => onInitDialog());

  return {
    render,
    /** @param {boolean} shown */
    setWorkspaceShown(shown) {
      inWorkspace = shown;
      renderButton();
      onRender();
    },
    /** The repository of the open project, when it lies in one. @param {string | null} name */
    setRepo(name) {
      repoName = name;
      renderButton();
      onRender();
    },
    describe,
  };
}
