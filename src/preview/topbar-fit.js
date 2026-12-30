// CHR-1569 — what gives way in the top bar's left pill, in the order of tag note `chr-1570`. The pill is never wider than
// its grid column, so the view tabs stay centred. `fitTopbar` decides from widths, `createTopbarFit` measures and applies.

/** The end of a cut name that always stays, and the shortest a name is cut to while something else can still give way. */
const KEPT_END = 7;
const MIN_CHARS = 16;
/** `size.project-name-min`. */
const PROJECT_MIN = 64;

/** `name` in at most `chars` characters, cut in the middle: the start, "…", the last 7. @param {string} name @param {number} chars */
export function middleCut(name, chars) {
  const all = Array.from(name);
  if (all.length <= chars) return name;
  return `${all.slice(0, Math.max(0, chars - KEPT_END - 1)).join("")}…${all.slice(-KEPT_END).join("")}`;
}

/**
 * All widths in px. `fixed` is what never goes; `repo` and `icon` include their gap; `project` is the shown width of the
 * project name and `projectGap` the gap that goes with it. `branch` is the name without the shared prefix, `leaf` without
 * any path; both empty without a branch.
 *
 * @param {{ room: number, fixed: number, repo: number, project: number, projectGap?: number, icon: number, branch: string, leaf: string, charWidth: number }} m
 * @returns {{ repo: boolean, project: number | null, icon: boolean, branch: string }} `project` null: the name is gone
 */
export function fitTopbar({ room, fixed, repo, project, projectGap = 0, icon, branch, leaf, charWidth }) {
  const shown = { repo: true, project: /** @type {number | null} */ (project), icon: true };
  const free = () => room - fixed - (shown.repo ? repo : 0) - (shown.project ?? -projectGap) - (shown.icon ? icon : 0);
  const chars = () => (charWidth > 0 ? Math.floor(free() / charWidth + 0.01) : 0);
  const needed = Math.min(Array.from(leaf).length, MIN_CHARS);
  const fits = () => free() >= 0 && chars() >= needed;

  const steps = [
    () => (shown.repo = false),
    () => (shown.project = Math.max(Math.min(project, PROJECT_MIN), Math.min(project, project + free() - needed * charWidth))),
    () => (shown.icon = false),
    () => (shown.project = null),
  ];
  for (const step of steps) {
    if (fits()) break;
    step();
  }

  const n = chars();
  const name = Array.from(branch).length <= n ? branch : middleCut(leaf, Math.max(n, KEPT_END + 1));
  return { ...shown, branch: name };
}

const width = (el) => el.getBoundingClientRect().width;
const gapOf = (el) => parseFloat(getComputedStyle(el).columnGap) || 0;

/**
 * Measures the pill at its natural width and applies `fitTopbar`. `run` on every change of the window, the project, the
 * branch or the uncommitted dot; a change of the tabs' width and late fonts it notices itself. The branch name to show
 * comes from `labelEl.dataset.name`.
 *
 * @param {{ topbarEl: HTMLElement, tabsEl: HTMLElement, brandEl: HTMLElement, buttonEl: HTMLElement, nameEl: HTMLElement, repoEl: HTMLElement, pickerEl: HTMLElement, triggerEl: HTMLElement, iconEl: HTMLElement, labelEl: HTMLElement, onFit: () => void }} els
 */
export function createTopbarFit({ topbarEl, tabsEl, brandEl, buttonEl, nameEl, repoEl, pickerEl, triggerEl, iconEl, labelEl, onFit }) {
  function measure() {
    buttonEl.classList.remove("is-fit-no-repo", "is-fit-no-name");
    triggerEl.classList.remove("is-fit-no-icon");
    nameEl.style.maxWidth = "";
    const branch = pickerEl.hidden ? "" : (labelEl.dataset.name ?? "");
    labelEl.textContent = branch;
    // The workspace has no tabs to keep clear of.
    if (document.body.classList.contains("in-workspace")) return;

    brandEl.classList.add("is-measuring");
    const natural = width(brandEl);
    const labelWidth = branch ? width(labelEl) : 0;
    const repoWidth = width(repoEl);
    const nameWidth = width(nameEl);
    const iconWidth = branch ? width(iconEl) : 0;
    brandEl.classList.remove("is-measuring");
    if (!natural) return; // not laid out

    const repo = repoWidth && repoWidth + gapOf(buttonEl);
    const icon = iconWidth && iconWidth + gapOf(triggerEl);
    const fitted = fitTopbar({
      room: (width(topbarEl) - width(tabsEl)) / 2 - gapOf(topbarEl),
      fixed: natural - repo - nameWidth - icon - labelWidth,
      repo,
      project: nameWidth,
      projectGap: nameWidth && gapOf(buttonEl),
      icon,
      branch,
      leaf: branch.slice(branch.lastIndexOf("/") + 1) || branch,
      charWidth: branch ? labelWidth / Array.from(branch).length : 0,
    });
    buttonEl.classList.toggle("is-fit-no-repo", !fitted.repo);
    buttonEl.classList.toggle("is-fit-no-name", nameWidth > 0 && fitted.project === null);
    if (fitted.project !== null && fitted.project < nameWidth) nameEl.style.maxWidth = `${fitted.project}px`;
    triggerEl.classList.toggle("is-fit-no-icon", !fitted.icon);
    labelEl.textContent = fitted.branch;
  }

  function run() {
    measure();
    onFit();
  }

  window.addEventListener("resize", run);
  if (typeof ResizeObserver === "function") new ResizeObserver(run).observe(tabsEl);
  document.fonts?.addEventListener("loadingdone", run);
  return { run };
}
