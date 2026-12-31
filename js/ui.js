// Small DOM helpers shared by the views. Text always goes in as text nodes,
// never as HTML, so uploaded names and model replies cannot inject markup.

/**
 * el("button", { type: "button", class: "button-primary", onclick }, "Save")
 * `class` and names with a dash are attributes; everything else is a property.
 */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name === "class" || name === "role" || name.includes("-")) node.setAttribute(name, value);
    else node[name] = value;
  }
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

/** A message box. Errors carry a word as well as a colour, and are announced. */
export function notice(kind, text) {
  const prefix = { danger: "Error: ", warning: "Warning: " }[kind] ?? "";
  return el("p", { class: `notice notice-${kind}`, role: kind === "danger" ? "alert" : "status" }, prefix + text);
}

let fieldCount = 0;

/** A labelled input with a hint and an error line. Returns { wrapper, input, setError }. */
export function textField({ label, hint, ...inputProps }) {
  const id = `field-${++fieldCount}`;
  // Always rendered, so a screen reader hears text that appears in it.
  const error = el("p", { class: "error small", id: `${id}-error`, "aria-live": "polite" });
  const input = el("input", { type: "text", id, "aria-describedby": `${id}-hint ${id}-error`, ...inputProps });
  const wrapper = el(
    "div",
    {},
    el("label", { htmlFor: id }, label),
    input,
    el("p", { class: "muted small", id: `${id}-hint`, hidden: !hint }, hint ?? ""),
    error,
  );
  /** Pass null to clear. */
  function setError(message) {
    error.textContent = message ? `Error: ${message}` : "";
    if (message) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
  }
  return { wrapper, input, setError };
}

/** Shows a dialog; resolves with its returnValue ("" when cancelled or closed). */
export function showDialog(dialog) {
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue);
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

/** Asks before something that cannot be undone. Resolves true or false. */
export async function confirmDialog({ title, message, confirmLabel }) {
  const dialog = el(
    "dialog",
    { "aria-label": title, "aria-describedby": "confirm-message" },
    el("h2", {}, title),
    el("p", { class: "user-text", id: "confirm-message" }, message),
    el(
      "form",
      { method: "dialog", class: "row" },
      el("button", { value: "", autofocus: true }, "Cancel"),
      el("button", { value: "confirm", class: "button-danger" }, confirmLabel),
    ),
  );
  return (await showDialog(dialog)) === "confirm";
}

/** Asks for one line of text. Resolves with it, or null when cancelled. */
export async function promptDialog({ title, label, value = "", confirmLabel, validate }) {
  const field = textField({ label, value, autocomplete: "off" });
  const form = el(
    "form",
    { class: "stack", noValidate: true },
    field.wrapper,
    el(
      "div",
      { class: "row" },
      el("button", { type: "submit", class: "button-primary" }, confirmLabel),
      el("button", { type: "button", onclick: () => dialog.close("") }, "Cancel"),
    ),
  );
  const dialog = el("dialog", { "aria-label": title }, el("h2", {}, title), form);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const problem = validate(field.input.value);
    field.setError(problem);
    if (problem) field.input.focus();
    else dialog.close("confirm");
  });
  return (await showDialog(dialog)) === "confirm" ? field.input.value : null;
}

let busy = 0;

function warnBeforeLeaving(event) {
  event.preventDefault();
  event.returnValue = ""; // older browsers need this as well
}

/** Runs `work`, warning before the tab is closed while any such work is running. */
export async function whileBusy(work) {
  if (++busy === 1) window.addEventListener("beforeunload", warnBeforeLeaving);
  try {
    return await work();
  } finally {
    if (--busy === 0) window.removeEventListener("beforeunload", warnBeforeLeaving);
  }
}
