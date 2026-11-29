// Use Cases tab — the variant pill and its menu (design chr-1301: usecases-storyboard-variant-menu, uc-variant-option,
// chrome-menu-panel, chrome-menu-divider). The pill in the case header names the flow on screen ("Base" or the variant's title,
// whichever way the variant was picked) and opens the menu: Base and each variant as `menuitemradio` in one group with their Applies
// when, then "Show coverage" with the short gap hint, then "Add variant". Built as the menu-button pattern (usecases-menu-button.js).
// Read only: picking a variant, Add variant and Show coverage are handlers of the controller.

import { h, icon } from "./usecases-dom.js";
import { menuButton } from "./usecases-menu-button.js";
import { traitChip } from "./usecases-parts.js";
import { coverageModel } from "./usecases-coverage.js";
import { variantChangeCount, whenEntries, plural } from "./usecases-data.js";

export const VARIANT_TRIGGER_ID = "sb-variant-trigger";
export const VARIANT_MENU_ID = "sb-variant-menu";
const GROUP_LABEL_ID = "sb-variant-group-label";

/** The title of the flow on screen: "Base", or the variant's title (the id when it has none, a variant that is gone from the list reads as its id). */
function currentTitle(ctx) {
  if (!ctx.variantId) return "Base";
  const variant = (ctx.base.variants ?? []).find((v) => v.id === ctx.variantId) ?? ctx.bundle.variant;
  return variant?.title ?? ctx.variantId;
}

/** One `uc-variant-option`: a `menuitemradio` button with the check, the title, the meta and the Applies-when line. */
function option({ id, title, meta, when, checked, onPick }) {
  return h(
    "button",
    { type: "button", class: "sb-vopt", role: "menuitemradio", "aria-checked": String(checked), dataset: { variant: id ?? "" }, onClick: onPick },
    icon("check", "sb-vopt-check"),
    h("span", { class: "sb-vopt-text" }, h("span", { class: "sb-vopt-head" }, h("span", { class: "sb-vopt-title" }, title), meta ? h("span", { class: "sb-vopt-meta" }, meta) : null), h("span", { class: "sb-vopt-when" }, when)),
  );
}

/**
 * The pill and the menu panel right after it.
 * @param {Record<string, any>} ctx the storyboard's context: `base`, `bundle`, `source`, `variantId`, `pool`, `paused`, `handlers` (`onVariant`, `onAddVariant`, `onShowCoverage`)
 * @returns {DocumentFragment}
 */
export function variantMenu(ctx) {
  const { base, source, pool, handlers, variantId } = ctx;
  const baseCase = base.use_case;
  const title = currentTitle(ctx);
  const pick = (id) => () => {
    menu.close();
    if ((id ?? null) !== (variantId ?? null)) handlers.onVariant?.(id);
  };

  const baseMeta = [plural((baseCase.steps ?? []).length, "step"), (baseCase.branches ?? []).length > 0 ? plural(baseCase.branches.length, "branch", "branches") : null].filter(Boolean).join(", ");
  const options = [option({ id: null, title: "Base", meta: baseMeta, when: "Applies when no variant matches", checked: !variantId, onPick: pick(null) })];
  for (const variant of base.variants ?? []) {
    const raw = (source?.variants ?? []).find((v) => v.id === variant.id);
    const conditions = whenEntries(variant.when, pool.dimensionsById);
    options.push(
      option({
        id: variant.id,
        title: variant.title ?? variant.id,
        meta: raw ? plural(variantChangeCount(raw, baseCase.steps, baseCase), "change") : "",
        when: conditions.length === 0 ? "Applies when no condition is set" : ["Applies when", conditions.flatMap((entry) => entry.values.map((v) => traitChip(entry.label, v.label)))],
        checked: variant.id === variantId,
        onPick: pick(variant.id),
      }),
    );
  }

  const paused = Boolean(ctx.paused);
  const gaps = handlers.onShowCoverage ? coverageModel(ctx) : null;
  const hint = gaps === null || gaps.total === 0 ? null : gaps.gaps > 0 ? `${plural(gaps.gaps, "trait value")} ${gaps.gaps === 1 ? "has" : "have"} no variant` : "All covered";
  const items = [
    h("div", { class: "sb-vm-label", id: GROUP_LABEL_ID }, "Show the flow for"),
    h("div", { role: "group", "aria-labelledby": GROUP_LABEL_ID, class: "sb-vopts" }, options),
    gaps
      ? [
          h("hr", { class: "sb-menu-sep" }),
          h(
            "button",
            { type: "button", id: "sb-variant-coverage", class: "sb-menu-item sb-menu-action", "aria-describedby": hint ? "sb-variant-coverage-hint" : null, onClick: () => run(handlers.onShowCoverage) },
            icon("grid_on"),
            h("span", { class: "sb-menu-label" }, "Show coverage"),
            hint ? h("span", { class: gaps.gaps > 0 ? "sb-menu-hint is-gap" : "sb-menu-hint", id: "sb-variant-coverage-hint" }, hint) : null,
          ),
        ]
      : null,
    h("hr", { class: "sb-menu-sep" }),
    h("button", { type: "button", id: "sb-variant-add", class: "sb-menu-item sb-menu-action", "aria-disabled": paused ? "true" : null, title: ctx.paused || null, onClick: () => (paused ? null : run(handlers.onAddVariant)) }, icon("add"), h("span", { class: "sb-menu-label" }, "Add variant")),
  ];

  const menu = menuButton({
    triggerId: VARIANT_TRIGGER_ID,
    menuId: VARIANT_MENU_ID,
    triggerProps: { class: "chrome-btn sb-variant-pill", "aria-label": `Variant: ${title}`, dataset: { variant: variantId ?? "" } },
    triggerChildren: [icon("stacks", variantId ? "sb-variant-icon is-variant" : "sb-variant-icon"), h("span", { class: "sb-variant-title" }, title), icon("expand_more", "sb-variant-chevron")],
    panelClass: "sb-menu sb-variant-menu",
    itemsClass: "sb-menu-items",
    items,
    initialFocus: (buttons) => buttons.find((b) => b.getAttribute("aria-checked") === "true") ?? buttons[0],
  });
  function run(action) {
    menu.close();
    action?.();
  }
  return menu.fragment;
}
