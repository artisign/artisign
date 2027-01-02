// CHR-1226 — "Acknowledge this finding" (design `analysis-findings-acknowledge`, `-invalid`): a native modal with a required reason.

import { h, icon } from "./usecases-dom.js";
import { SEVERITIES } from "./analysis-findings-data.js";

export const REASON_LIMIT = 500;

/** The severity as icon and word, never colour alone. */
export function severityTag(severity) {
  const known = SEVERITIES.find((s) => s.id === severity) ?? SEVERITIES[2];
  return h("span", { class: "an-severity", dataset: { severity: known.id } }, icon(known.icon), known.label);
}

/**
 * @param {{ finding: Record<string, any>, draft: string, onDraft: (text: string) => void, submit: (reason: string) => Promise<{ ok: boolean, message?: string }>, onClosed: (saved: boolean) => void }} args
 */
export function openAcknowledgeDialog({ finding, draft, onDraft, submit, onClosed }) {
  let saving = false;
  let attempted = false;
  let serverError = "";
  let saved = false;

  const field = h("textarea", { class: "an-reason", id: "analysis-ack-reason", rows: "4", autofocus: true, "aria-required": "true", "aria-describedby": "analysis-ack-hint analysis-ack-count" });
  field.value = draft;
  const hint = h("span", { class: "an-reason-hint", id: "analysis-ack-hint" });
  const count = h("span", { class: "an-reason-count", id: "analysis-ack-count" });
  const confirm = h("button", { type: "button", class: "dialog-btn dialog-btn--confirm", dataset: { action: "confirm-acknowledge" }, onClick: () => void save() }, "Acknowledge");
  const cancel = h("button", { type: "button", class: "dialog-btn", onClick: () => dialog.close() }, "Cancel");
  const closeButton = h("button", { type: "button", class: "float-icon-btn", "aria-label": "Close", onClick: () => dialog.close() }, icon("close"));
  const sub = h("p", { class: "float-dialog-sub" }, "It leaves the open list and the counts, for you and for agents.");
  const body = h(
    "div",
    { class: "float-dialog-body" },
    h("div", { class: "an-ack-finding" }, severityTag(finding.severity), h("p", { class: "an-message" }, finding.message)),
    h("div", { class: "an-reason-field" }, h("label", { class: "an-reason-label", for: "analysis-ack-reason" }, "Reason"), field, h("div", { class: "an-reason-foot" }, hint, " ", count)),
  );
  const foot = h("footer", { class: "float-dialog-foot" }, cancel, confirm);
  const dialog = h(
    "dialog",
    { class: "float-dialog an-dialog", id: "analysis-ack-dialog", "aria-labelledby": "analysis-ack-title", closedby: "any" },
    h("header", { class: "float-dialog-head" }, h("div", { class: "float-dialog-titles" }, h("h1", { class: "float-dialog-title", id: "analysis-ack-title" }, "Acknowledge this finding"), sub), closeButton),
    body,
    foot,
  );

  function draw() {
    const length = field.value.trim().length;
    const over = length - REASON_LIMIT;
    const error = serverError || (over > 0 ? `Shorten it by ${over} character${over === 1 ? "" : "s"}` : attempted && length === 0 ? "Write why this is fine as it is" : "");
    hint.replaceChildren(...(error ? [icon("error"), document.createTextNode(error)] : [document.createTextNode("Required. Agents read it before they touch this part.")]));
    if (error) hint.setAttribute("role", "alert");
    else hint.removeAttribute("role");
    field.setAttribute("aria-invalid", String(error !== "" && !serverError));
    count.textContent = `${length} / ${REASON_LIMIT}`;
    count.classList.toggle("is-over", over > 0);
  }

  /** A write on its way cannot be called off, so nothing closes the dialog until it has answered. */
  function setSaving(value) {
    saving = value;
    cancel.disabled = value;
    closeButton.disabled = value;
    dialog.setAttribute("closedby", value ? "none" : "any");
  }

  async function save() {
    if (saving) return;
    const reason = field.value.trim();
    if (reason.length === 0 || reason.length > REASON_LIMIT) {
      attempted = true;
      draw();
      field.focus();
      return;
    }
    setSaving(true);
    serverError = "";
    confirm.textContent = "Acknowledging";
    draw();
    const res = await submit(reason);
    setSaving(false);
    confirm.textContent = "Acknowledge";
    if (res.ok) {
      saved = true;
      dialog.close();
      return;
    }
    serverError = res.message ?? "The acknowledgement could not be saved.";
    draw();
  }

  field.addEventListener("input", () => {
    attempted = false;
    serverError = "";
    onDraft(field.value);
    draw();
  });
  field.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void save();
    }
  });
  dialog.addEventListener("cancel", (event) => {
    if (saving) event.preventDefault();
  });
  dialog.addEventListener("close", () => {
    dialog.remove();
    onClosed(saved);
  });
  // Light dismiss where the browser has no `closedby` (Safari).
  if (!("closedBy" in dialog)) {
    let pressedOutside = false;
    const outside = (event) => {
      const box = dialog.getBoundingClientRect();
      return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
    };
    dialog.addEventListener("pointerdown", (event) => (pressedOutside = outside(event)));
    dialog.addEventListener("pointerup", (event) => {
      if (!saving && pressedOutside && outside(event)) dialog.close();
    });
  }

  draw();
  document.body.append(dialog);
  dialog.showModal();

  return {
    id: finding.id,
    saving: () => saving,
    /** The finding disappeared while the dialog was open: only Close is left. */
    gone() {
      if (dialog.dataset.gone) return;
      dialog.dataset.gone = "true";
      closeButton.hidden = true;
      sub.hidden = true;
      body.replaceChildren(h("p", { class: "an-gone", role: "status" }, "This finding no longer occurs"));
      const done = h("button", { type: "button", class: "dialog-btn", onClick: () => dialog.close() }, "Close");
      foot.replaceChildren(done);
      done.focus();
    },
    close: () => dialog.close(),
  };
}
