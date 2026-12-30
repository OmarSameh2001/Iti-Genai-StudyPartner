import { addDocument, deleteDocument, keepStorage, listDocuments } from "../db.js";
import { fileError, parseRoute } from "../logic.js";
import { confirmDialog, el, notice } from "../ui.js";

// Refusals from uploads that finished after their page was left, by subject id.
const keptRefusals = new Map();

function isShowing(subjectId) {
  const { name, params } = parseRoute(location.hash);
  return name === "subject" && params.id === subjectId;
}

/** An error box about one of the user's files. */
function fileNotice(text) {
  const box = notice("danger", text);
  box.classList.add("user-text");
  return box;
}

export async function renderMaterial({ user, subjectId, refresh }) {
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

  /** Redraws the list. Returns the delete buttons in the order shown. */
  async function renderList() {
    const documents = await listDocuments(user.id, subjectId);
    const buttons = documents.map((record) =>
      el(
        "button",
        { type: "button", class: "button-danger", "aria-label": `Delete ${record.filename}`, onclick: () => remove(record) },
        "Delete",
      ),
    );
    const items = documents.map((record, index) =>
      el(
        "li",
        {},
        el(
          "div",
          {},
          el("div", { class: "user-text" }, record.filename),
          el("div", { class: "muted small" }, `Added ${new Date(record.createdAt).toLocaleString()}`),
        ),
        el(
          "div",
          { class: "row" },
          record.status === "uploaded" ? el("span", { class: "badge" }, "Not indexed yet") : null,
          buttons[index],
        ),
      ),
    );
    content.replaceChildren(
      items.length
        ? el("ul", { class: "list", "aria-label": "Files" }, ...items)
        : el("p", { class: "muted" }, "No files yet."),
    );
    return buttons;
  }

  /** Stores one file. Returns why it was refused or failed, or null. */
  async function store(file) {
    try {
      const head = await file.slice(0, 1024).arrayBuffer();
      const problem = fileError({ name: file.name, size: file.size, head });
      if (problem) return problem;
      await addDocument(user.id, subjectId, { filename: file.name, blob: file });
      return null;
    } catch (error) {
      console.error(error);
      if (error?.name === "QuotaExceededError") {
        return "Browser storage is full. Delete some files and try again.";
      }
      return "This file could not be saved. Try again.";
    }
  }

  async function upload() {
    const files = [...input.files];
    if (!files.length) return;
    keepStorage(); // not awaited: the browser may take its time to answer
    input.disabled = true;
    messages.replaceChildren();
    status.textContent = "Uploading…";
    let stored = 0;
    const refusals = [];
    try {
      for (const file of files) {
        const problem = await store(file);
        if (problem) {
          refusals.push(`${file.name} was not uploaded. ${problem}`);
          messages.append(fileNotice(refusals.at(-1)));
        } else stored += 1;
      }
      await renderList();
    } finally {
      status.textContent = `Uploaded ${stored} of ${files.length} ${files.length === 1 ? "file" : "files"}.`;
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
      status.textContent = "File deleted.";
    } catch (error) {
      console.error(error);
      messages.replaceChildren(fileNotice(`${record.filename} could not be deleted. Reload and try again.`));
    }
    const buttons = await renderList();
    (buttons[Math.min(Math.max(position, 0), buttons.length - 1)] ?? input).focus();
  }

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
    content,
  );
}
