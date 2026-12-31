import { addSubject, deleteSubject, listSubjects, listSubjectStats, renameSubject } from "../db.js";
import { overallScore, percent, subjectNameError, topicStats } from "../logic.js";
import { confirmDialog, el, notice, promptDialog } from "../ui.js";

/** A subject's progress in one line. */
function progressLine({ files, tasks, questions, attempts }) {
  const score = overallScore(topicStats(questions, attempts));
  const done = tasks.filter((task) => task.status === "done").length;
  return [
    `${files} ${files === 1 ? "file" : "files"}`,
    score === null ? "No quiz score yet" : `Average score ${percent(score)}`,
    tasks.length ? `${done} of ${tasks.length} ${tasks.length === 1 ? "task" : "tasks"} done` : "No tasks yet",
  ].join(" · ");
}

export async function renderSubjects({ user }) {
  const addButton = el("button", { type: "button", class: "button-primary", onclick: add }, "Add subject");
  const messages = el("div");
  const content = el("div");

  /** Redraws the cards. Returns them by subject id, in the order shown. */
  async function renderList() {
    const [subjects, stats] = await Promise.all([listSubjects(user.id), listSubjectStats(user.id)]);
    // A subject added in another tab between the two reads has no stats yet.
    const none = { files: 0, tasks: [], questions: [], attempts: [] };
    const cards = new Map(subjects.map((subject) => [subject.id, card(subject, stats.get(subject.id) ?? none)]));
    content.replaceChildren(
      cards.size
        ? el("div", { class: "grid" }, ...[...cards.values()].map(({ item }) => item))
        : el("p", { class: "muted" }, "No subjects yet. Add one to start uploading material."),
    );
    return cards;
  }

  function card(subject, stats) {
    const link = el("a", { href: `#/subjects/${subject.id}/material` }, subject.name);
    const renameButton = el(
      "button",
      { type: "button", "aria-label": `Rename ${subject.name}`, onclick: () => rename(subject) },
      "Rename",
    );
    const item = el(
      "article",
      { class: "card stack" },
      el("h2", { class: "user-text" }, link),
      el("p", { class: "muted small" }, progressLine(stats)),
      el(
        "div",
        { class: "row" },
        renameButton,
        el(
          "button",
          { type: "button", class: "button-danger", "aria-label": `Delete ${subject.name}`, onclick: () => remove(subject) },
          "Delete",
        ),
      ),
    );
    return { item, link, renameButton };
  }

  /** Saves, redraws, and focuses whatever `focusTarget` picks from the new cards. */
  async function apply(change, focusTarget) {
    messages.replaceChildren();
    let result;
    try {
      result = await change();
    } catch (error) {
      console.error(error);
      messages.replaceChildren(notice("danger", "That change could not be saved. Try again."));
    }
    const cards = await renderList();
    ((result !== undefined && focusTarget(cards, result)) || addButton).focus();
  }

  async function add() {
    const name = await promptDialog({
      title: "Add subject",
      label: "Subject name",
      confirmLabel: "Add",
      validate: subjectNameError,
    });
    if (name === null) return;
    await apply(
      () => addSubject(user.id, name),
      (cards, subject) => cards.get(subject.id)?.link,
    );
  }

  async function rename(subject) {
    const name = await promptDialog({
      title: "Rename subject",
      label: "Subject name",
      value: subject.name,
      confirmLabel: "Save",
      validate: subjectNameError,
    });
    if (name === null) return;
    await apply(
      () => renameSubject(user.id, subject.id, name),
      (cards) => cards.get(subject.id)?.renameButton,
    );
  }

  async function remove(subject) {
    const confirmed = await confirmDialog({
      title: "Delete subject?",
      message: `"${subject.name}" will be deleted with its files, quizzes, tasks and scores. This cannot be undone.`,
      confirmLabel: "Delete",
    });
    if (!confirmed) return;
    // Focus moves to the card that takes the deleted one's place.
    let position = 0;
    await apply(
      async () => {
        position = (await listSubjects(user.id)).findIndex(({ id }) => id === subject.id);
        await deleteSubject(user.id, subject.id);
        return position;
      },
      (cards) => {
        const left = [...cards.values()];
        return left[Math.min(position, left.length - 1)]?.link;
      },
    );
  }

  await renderList();
  return el(
    "div",
    { class: "stack" },
    el("div", { class: "row row-between" }, el("h1", {}, "Subjects"), addButton),
    messages,
    content,
  );
}
