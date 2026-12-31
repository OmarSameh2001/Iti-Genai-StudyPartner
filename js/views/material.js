import { addDocument, deleteDocument, keepStorage, listDocuments } from "../db.js";
import {
  cancelDocument,
  cancelIndexing,
  indexDocuments,
  indexingState,
  isIndexingHere,
  subscribe,
  watchProcessing,
} from "../ingest.js";
import { fileError, parseRoute } from "../logic.js";
import { getSettings, SETTINGS_KEY } from "../ollama.js";
import { confirmDialog, el, notice } from "../ui.js";

// Refusals from uploads that finished after their page was left, by subject id.
const keptRefusals = new Map();

function isShowing(subjectId) {
  const { name, params } = parseRoute(location.hash);
  return name === "subject" && params.id === subjectId && params.tab === "material";
}

/** An error box about one of the user's files. */
function fileNotice(text) {
  const box = notice("danger", text);
  box.classList.add("user-text");
  return box;
}

/** How a file's status reads: the badge in words, a line about it, and the button it needs. */
function describe(record, state, embedModel) {
  if (state.job?.documentId === record.id) return { badge: "Indexing", kind: "warning" };
  if (state.waiting.has(record.id)) return { badge: "Waiting to be indexed", kind: "info" };
  if (record.status === "processing") return { badge: "Indexing", kind: "warning" };
  if (record.status === "failed") {
    return { badge: "Failed", kind: "danger", detail: `Error: ${record.error}`, action: "Index" };
  }
  if (record.status !== "ready") return { badge: "Not indexed yet", action: "Index" };
  if (record.embedModel !== embedModel) {
    return {
      badge: "Needs indexing again",
      kind: "warning",
      detail: `Indexed with the embedding model ${record.embedModel}, but Settings now has ${embedModel}.`,
      action: "Index again",
    };
  }
  const pages = record.pages === null ? "" : `, ${record.pages} ${record.pages === 1 ? "page" : "pages"}`;
  return { badge: `Ready${pages}`, kind: "success" };
}

/** Hides or shows `element`; a focus it would lose goes to `fallback`. */
function setHidden(element, hidden, fallback) {
  const focused = hidden && element.contains(document.activeElement);
  element.hidden = hidden;
  if (focused) fallback.focus();
}

export async function renderMaterial({ user, subjectId, refresh, signal }) {
  const input = el("input", {
    type: "file",
    id: "material-files",
    accept: ".pdf,.txt,.md",
    multiple: true,
    "aria-describedby": "material-hint",
    onchange: upload,
  });
  const status = el("p", { class: "muted small", role: "status" });
  const messages = el("div");
  const content = el("div");

  // Visible progress is not announced part by part; the hidden line says when a
  // file starts and how it ends.
  const announcer = el("p", { class: "visually-hidden", "aria-live": "polite" });
  const progressText = el("p", { class: "user-text" });
  const waitingText = el("p", { class: "muted small" });
  const bar = el("progress", { "aria-label": "Indexing progress" });
  const cancelButton = el(
    "button",
    {
      type: "button",
      onclick: () => {
        announcer.textContent = "Indexing cancelled.";
        cancelIndexing();
      },
    },
    "Cancel indexing",
  );
  const progressBox = el("div", { hidden: true }, progressText, bar, waitingText, cancelButton);
  const problemBox = el("div");
  let indexable = []; // files an Index button is offered for, newest first
  const indexAll = el(
    "button",
    { type: "button", class: "button-secondary", onclick: () => indexDocuments(user.id, indexable.toReversed()) },
    "Index all",
  );
  const indexAllBox = el("div", { hidden: true }, indexAll);

  const list = el("ul", { class: "list", "aria-label": "Files" });
  const empty = el("p", { class: "muted" }, "No files yet.");
  const rows = new Map(); // document id -> its row, kept so that focus stays put
  const watched = new Set();

  function makeRow(record) {
    const row = { record };
    row.badge = el("span", { class: "badge" });
    row.detail = el("div", { class: "small user-text" });
    row.index = el("button", { type: "button", onclick: () => indexDocuments(user.id, [row.record]) });
    row.remove = el(
      "button",
      { type: "button", class: "button-danger", "aria-label": `Delete ${record.filename}`, onclick: () => remove(row.record) },
      "Delete",
    );
    row.item = el(
      "li",
      {},
      el(
        "div",
        {},
        el("div", { class: "user-text" }, record.filename),
        el("div", { class: "muted small" }, `Added ${new Date(record.createdAt).toLocaleString()}`),
        row.detail,
      ),
      el("div", { class: "row" }, row.badge, row.index, row.remove),
    );
    rows.set(record.id, row);
    return row;
  }

  function fillRow(row, record, { badge, kind, detail = "", action }) {
    row.record = record;
    row.badge.textContent = badge;
    row.badge.className = kind ? `badge badge-${kind}` : "badge";
    row.detail.textContent = detail;
    row.detail.hidden = !detail;
    row.detail.classList.toggle("error", kind === "danger");
    if (action) {
      row.index.textContent = action;
      row.index.setAttribute("aria-label", `${action} ${record.filename}`);
    }
    setHidden(row.index, !action, row.remove);
  }

  /** Redraws the list. Returns the delete buttons in the order shown. */
  async function drawList() {
    const documents = await listDocuments(user.id, subjectId);
    const state = indexingState(user.id);
    const { embedModel } = getSettings();
    for (const [id, row] of rows) {
      if (documents.some((record) => record.id === id)) continue;
      row.item.remove();
      rows.delete(id);
    }
    indexable = [];
    const buttons = documents.map((record, position) => {
      const row = rows.get(record.id) ?? makeRow(record);
      const shown = describe(record, state, embedModel);
      fillRow(row, record, shown);
      if (shown.action) indexable.push(record);
      // Moved only when out of place: moving an element takes the focus from it.
      if (list.children[position] !== row.item) list.insertBefore(row.item, list.children[position] ?? null);
      // Perhaps left behind by a closed tab.
      if (record.status === "processing" && !isIndexingHere(record.id) && !watched.has(record.id)) {
        watched.add(record.id);
        watchProcessing(user.id, record.id, { signal }).finally(() => watched.delete(record.id));
      }
      return row.remove;
    });
    const shownNow = documents.length ? list : empty;
    if (content.firstChild !== shownNow) content.replaceChildren(shownNow);
    setHidden(indexAllBox, indexable.length < 2, progressBox.hidden ? input : cancelButton);
    return buttons;
  }

  // One redraw at a time, so an older read never lands on top of a newer one.
  let drawing = Promise.resolve();
  function renderList() {
    drawing = drawing.then(drawList, drawList);
    return drawing;
  }

  function drawProgress() {
    const { job, waiting, problem } = indexingState(user.id);
    if (job) {
      const parts = job.total ? `${job.done} of ${job.total} parts` : "reading the file";
      progressText.textContent = `Indexing ${job.filename}: ${parts}`;
    } else {
      progressText.textContent = "Starting to index…";
    }
    if (job?.total) {
      bar.max = job.total;
      bar.value = job.done;
    } else bar.removeAttribute("value");
    waitingText.textContent = job && waiting.size ? `${waiting.size} more waiting.` : "";
    setHidden(progressBox, !job && !waiting.size, input);
    // Written only when it changes, so the alert is not announced twice.
    if (problemBox.textContent !== (problem ? `Error: ${problem}` : "")) {
      problemBox.replaceChildren(...(problem ? [fileNotice(problem)] : []));
    }
  }

  function update() {
    drawProgress();
    renderList().catch((error) => console.error(error));
  }

  function onIndexing({ type, filename, outcome }) {
    if (type === "started") announcer.textContent = `Indexing ${filename}.`;
    if (type === "finished" && outcome === "ready") announcer.textContent = `${filename} is ready.`;
    if (type === "finished" && outcome === "failed") announcer.textContent = `${filename} could not be indexed.`;
    update();
  }

  /** Stores one file. Returns { record }, or { problem } saying why it was refused or failed. */
  async function store(file) {
    try {
      const head = await file.slice(0, 1024).arrayBuffer();
      const problem = fileError({ name: file.name, size: file.size, head });
      if (problem) return { problem };
      return { record: await addDocument(user.id, subjectId, { filename: file.name, blob: file }) };
    } catch (error) {
      console.error(error);
      if (error?.name === "QuotaExceededError") {
        return { problem: "Browser storage is full. Delete some files and try again." };
      }
      return { problem: "This file could not be saved. Try again." };
    }
  }

  async function upload() {
    const files = [...input.files];
    if (!files.length) return;
    keepStorage(); // not awaited: the browser may take its time to answer
    input.disabled = true;
    messages.replaceChildren();
    status.textContent = "Uploading…";
    const stored = [];
    const refusals = [];
    try {
      for (const file of files) {
        const { record, problem } = await store(file);
        if (problem) {
          refusals.push(`${file.name} was not uploaded. ${problem}`);
          messages.append(fileNotice(refusals.at(-1)));
        } else stored.push(record);
      }
      indexDocuments(user.id, stored);
      await renderList();
    } finally {
      status.textContent = `Uploaded ${stored.length} of ${files.length} ${files.length === 1 ? "file" : "files"}.`;
      input.value = ""; // so the same file can be chosen again
      input.disabled = false;
      if (document.activeElement === document.body) input.focus();
      // The page was left meanwhile: hand over to the one showing now, or the next.
      if (!content.isConnected) {
        if (refusals.length) {
          keptRefusals.set(subjectId, [...(keptRefusals.get(subjectId) ?? []), ...refusals]);
        }
        if (isShowing(subjectId)) refresh();
      }
    }
  }

  async function remove(record) {
    const confirmed = await confirmDialog({
      title: "Delete file?",
      message: `"${record.filename}" will be deleted. This cannot be undone.`,
      confirmLabel: "Delete",
    });
    if (!confirmed) return;
    messages.replaceChildren();
    status.textContent = "";
    // Focus moves to the file that takes the deleted one's place.
    let position = 0;
    try {
      position = (await listDocuments(user.id, subjectId)).findIndex(({ id }) => id === record.id);
      await deleteDocument(user.id, record.id);
      cancelDocument(record.id);
      status.textContent = "File deleted.";
    } catch (error) {
      console.error(error);
      messages.replaceChildren(fileNotice(`${record.filename} could not be deleted. Reload and try again.`));
    }
    const buttons = await renderList();
    (buttons[Math.min(Math.max(position, 0), buttons.length - 1)] ?? input).focus();
  }

  subscribe(onIndexing, { signal });
  // Settings may have changed the embedding model, here or in another tab.
  document.addEventListener("close", update, { capture: true, signal });
  window.addEventListener("storage", (event) => event.key === SETTINGS_KEY && update(), { signal });
  drawProgress();
  await renderList();
  const kept = keptRefusals.get(subjectId);
  if (kept) {
    messages.append(...kept.map(fileNotice));
    // Forget them only once they are on screen: a newer render may replace this one.
    setTimeout(() => {
      if (content.isConnected && keptRefusals.get(subjectId) === kept) keptRefusals.delete(subjectId);
    });
  }
  return el(
    "section",
    { class: "stack" },
    el("h2", {}, "Material"),
    el(
      "div",
      {},
      el("label", { htmlFor: input.id }, "Upload files"),
      input,
      el("p", { class: "muted small", id: "material-hint" }, "PDF, TXT or MD files, up to 20 MB each."),
    ),
    status,
    messages,
    announcer,
    problemBox,
    progressBox,
    indexAllBox,
    content,
  );
}
