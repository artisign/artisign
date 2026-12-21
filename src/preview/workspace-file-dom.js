// The two small pieces the changes mode and the external commit dialog share (CHR-1453): the status letter and the counts of a changed file.

import { h } from "./usecases-dom.js";
import { STATUS_LABEL, STATUS_LETTER, countsOf, pathParts } from "./workspace-diff.js";

/** The counts of a row or of the diff head: "+14 −3" as coloured spans, or a word. */
export function countsEl(entry, cls = "ws-counts") {
  const counts = countsOf(entry);
  if (counts.kind === "text") return h("span", { class: cls }, counts.text);
  return h("span", { class: cls }, counts.added ? h("span", { class: "ws-added" }, counts.added) : null, counts.added && counts.removed ? " " : null, counts.removed ? h("span", { class: "ws-removed" }, counts.removed) : null);
}

/** The letter in front of a file: A, M, D, R, with its word as the accessible name. */
export const statusChip = (status) => h("span", { class: "ws-file-status", dataset: { status }, role: "img", "aria-label": STATUS_LABEL[status], title: STATUS_LABEL[status] }, STATUS_LETTER[status]);

/** The path of a file: the folder quiet, the name strong, a rename with its old name in front. */
export function pathEl(entry) {
  const parts = pathParts(entry);
  return h("span", { class: "ws-file-path ws-mono" }, parts.dir ? h("span", { class: "ws-file-dir" }, parts.dir) : null, parts.from ? h("span", { class: "ws-file-from" }, `${parts.from} \u2192 `) : null, h("span", { class: "ws-file-name" }, parts.name));
}
