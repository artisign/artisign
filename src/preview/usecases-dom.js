// Use Cases tab — a small element builder. Text always goes in as text nodes, never as markup, so persona names, step
// actions and example values (agent- or human-authored) cannot inject HTML into the shell.

/**
 * @param {string} tag
 * @param {Record<string, any> | null} [props] `class`, `dataset`, `title` (becomes `data-tooltip`), `style` (object of CSS custom properties / properties), `onClick`-style handlers, `text`; `true` sets a boolean attribute, `false`/`null`/`undefined` skips
 * @param {...any} children strings, nodes, arrays (flattened) or nothing
 * @returns {HTMLElement}
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") el.className = value;
    else if (key === "dataset") Object.assign(el.dataset, value);
    else if (key === "style") for (const [name, v] of Object.entries(value)) el.style.setProperty(name, String(v));
    else if (key === "text") el.textContent = value;
    else if (key === "title" && tag !== "iframe") el.setAttribute("data-tooltip", String(value)); // the shared tooltip (CHR-1285), never the native one
    else if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2).toLowerCase(), value);
    else el.setAttribute(key, value === true ? "" : String(value));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(el, child);
    else el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/** A Material Symbols ligature (the shell's icon font). */
export function icon(name, extra = "") {
  return h("span", { class: extra ? `icon ${extra}` : "icon", "aria-hidden": "true" }, name);
}

/** Replaces the children of `el` — like replaceChildren, but null / false / nested arrays are tolerated (replaceChildren would write the text "null"). */
export function fill(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

export function clear(el) {
  el.replaceChildren();
  return el;
}

// What another module puts on a node that was drawn here (agent-entries.js: the avatar on a list row): left alone.
const FOREIGN_CLASS = "agent-entry";
const FOREIGN_ATTRIBUTES = ["data-agent-entry", "aria-describedby"];

/**
 * Brings the children of `parent` to what `next` shows, on the nodes that are there: focus, an open menu's button and a
 * press that has not been released yet survive, and what did not change is not written. Nodes pair up by `keyOf`, else by
 * tag and class, so a kept node keeps its listeners: they must not close over anything that pairing does not fix.
 * @param {Node} parent
 * @param {Node[]} next
 * @param {(node: any) => string | undefined} [keyOf]
 */
export function patchChildren(parent, next, keyOf = () => undefined) {
  const ids = (nodes) => {
    const seen = new Map();
    return nodes.map((node) => {
      const kind = `${node.nodeName} ${keyOf(node) ?? node.dataset?.severity ?? node.getAttribute?.("class") ?? ""}`;
      seen.set(kind, (seen.get(kind) ?? 0) + 1);
      return `${kind} ${seen.get(kind)}`;
    });
  };
  const own = () => [...parent.childNodes].filter((node) => !(/** @type {Element} */ (node).classList?.contains(FOREIGN_CLASS)));
  const wanted = ids(next);
  const kept = new Map();
  const old = own();
  ids(old).forEach((id, i) => {
    if (wanted.includes(id)) kept.set(id, old[i]);
    else old[i].remove(); // first, so that what stays does not have to move
  });
  next.forEach((node, i) => {
    const same = kept.get(wanted[i]);
    if (same) patchNode(same, node);
    const child = same ?? node;
    const there = own()[i];
    if (there !== child) parent.insertBefore(child, there ?? null);
  });
}

/** `patchChildren` for one node that stays: its attributes and everything in it come to show what `next` shows. */
export function patchNode(old, next) {
  if (old.nodeType !== 1) {
    if (old.nodeValue !== next.nodeValue) old.nodeValue = next.nodeValue;
    return;
  }
  const opens = old.hasAttribute("aria-haspopup"); // whether its menu is open is the menu's to say
  for (const { name, value } of [...next.attributes]) {
    if (opens && name === "aria-expanded") continue;
    if (name === "style") {
      // Property by property: a custom property another module set on the node stays.
      for (const property of Array.from(next.style)) if (old.style.getPropertyValue(property) !== next.style.getPropertyValue(property)) old.style.setProperty(property, next.style.getPropertyValue(property));
    } else if (old.getAttribute(name) !== value) old.setAttribute(name, value);
  }
  for (const { name } of [...old.attributes]) if (!next.hasAttribute(name) && name !== "style" && !FOREIGN_ATTRIBUTES.includes(name)) old.removeAttribute(name);
  patchChildren(old, [...next.childNodes]);
}
