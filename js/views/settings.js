// The settings dialog, and the line in the header saying whether the AI is ready.
import { ollamaUrlError } from "../logic.js";
import { checkHealth, getSettings, pullCommand, saveSettings, SETTINGS_KEY } from "../ollama.js";
import { el, showDialog, textField } from "../ui.js";

const RECHECK_MS = 30_000;

const health = document.getElementById("health");
let checkedAt = 0;
let latest = 0;

function showStatus(text, kind) {
  // Written only when it changes, so screen readers are not told the same twice.
  if (health.textContent === text) return;
  health.textContent = text;
  health.className = text ? `badge badge-${kind}` : "";
}

function summary({ reachable, chat, embed }) {
  if (!reachable) return ["Ollama not reachable", "danger"];
  if (!chat && !embed) return ["AI models missing", "warning"];
  if (!chat) return ["Chat model missing", "warning"];
  if (!embed) return ["Embedding model missing", "warning"];
  return ["AI ready", "success"];
}

/**
 * Updates the header, at most every 30 seconds unless `force`. Callers do not
 * wait for it: a page never depends on Ollama to show.
 */
export async function updateHealth({ force = false } = {}) {
  if (!force && checkedAt && Date.now() - checkedAt < RECHECK_MS) return;
  checkedAt = Date.now();
  const turn = ++latest;
  const result = await checkHealth();
  if (turn === latest) showStatus(...summary(result));
}

/** Forgets the status, for when nobody is logged in. */
export function clearHealth() {
  latest += 1;
  checkedAt = 0;
  showStatus("");
}

/* ---------- Dialog ---------- */

const modelError = (value) => (value.trim() ? null : "Enter a model name.");

/** What the check found, one sentence per line. */
function report(result, settings) {
  if (!result.reachable) {
    return [
      el("p", { class: "user-text" }, `Ollama is not reachable at ${settings.baseUrl}. Start Ollama, then check again.`),
    ];
  }
  const model = (kind, name, available) =>
    available
      ? el("p", { class: "user-text" }, `${kind} model ${name} is available.`)
      : el(
          "p",
          { class: "user-text" },
          `${kind} model ${name} is not available. To install it, run `,
          el("code", {}, pullCommand(name)),
          ", or enter another installed model above.",
        );
  return [
    el("p", {}, "Ollama is reachable."),
    result.chatModel === settings.chatModel
      ? model("Chat", settings.chatModel, result.chat)
      : el(
          "p",
          { class: "user-text" },
          `${settings.chatModel} is not installed, so ${result.chatModel} is used instead.`,
        ),
    model("Embedding", settings.embedModel, result.embed),
  ];
}

export async function openSettings() {
  const saved = getSettings();
  const url = textField({ label: "Ollama address", value: saved.baseUrl, autocomplete: "off", spellcheck: false });
  const chat = textField({ label: "Chat model", value: saved.chatModel, autocomplete: "off", spellcheck: false });
  const embed = textField({
    label: "Embedding model",
    value: saved.embedModel,
    hint: "After changing this, your files must be indexed again.",
    autocomplete: "off",
    spellcheck: false,
  });
  // A section, so that .stack keeps it rendered while empty and it still announces.
  const result = el("section", { role: "status" });
  let checking = null; // AbortController of the check in progress

  /** The typed settings, or null after marking what is wrong with them. */
  function read() {
    const fields = [
      [url, ollamaUrlError(url.input.value.trim())],
      [chat, modelError(chat.input.value)],
      [embed, modelError(embed.input.value)],
    ];
    for (const [field, problem] of fields) field.setError(problem);
    const wrong = fields.find(([, problem]) => problem);
    if (wrong) {
      wrong[0].input.focus();
      return null;
    }
    return {
      baseUrl: new URL(url.input.value.trim()).origin,
      chatModel: chat.input.value.trim(),
      embedModel: embed.input.value.trim(),
    };
  }

  function forgetResult() {
    checking?.abort();
    result.replaceChildren();
  }

  async function check() {
    forgetResult();
    const settings = read();
    if (!settings) return;
    checking = new AbortController();
    const { signal } = checking;
    result.replaceChildren(el("p", {}, "Checking…"));
    try {
      const found = await checkHealth({ signal, settings });
      result.replaceChildren(...report(found, settings));
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  }

  const form = el(
    "form",
    { class: "stack", noValidate: true, oninput: forgetResult },
    url.wrapper,
    chat.wrapper,
    embed.wrapper,
    el("div", {}, el("button", { type: "button", onclick: check }, "Check connection")),
    result,
    el(
      "div",
      { class: "row dialog-actions" },
      el("button", { type: "submit", class: "button-primary" }, "Save"),
      el("button", { type: "button", onclick: () => dialog.close("") }, "Cancel"),
    ),
  );
  const dialog = el("dialog", { "aria-label": "Settings", "data-outlives-redraw": "" }, el("h2", {}, "Settings"), form);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const settings = read();
    if (!settings) return;
    saveSettings(settings);
    dialog.close("save");
    updateHealth({ force: true });
  });
  await showDialog(dialog);
  checking?.abort();
}

document.getElementById("settings").addEventListener("click", openSettings);
// Settings saved in another tab apply here too.
window.addEventListener("storage", (event) => {
  if (event.key === SETTINGS_KEY && checkedAt) updateHealth({ force: true });
});
