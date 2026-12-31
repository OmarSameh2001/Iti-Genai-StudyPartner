import { USER_KEY } from "../auth.js";
import { deleteQuiz, getQuiz, listChunks, listProgress, listQuizzes } from "../db.js";
import { DIFFICULTIES, QUESTION_TYPES, quizFormError, scoreHistory } from "../logic.js";
import { getSettings } from "../ollama.js";
import { generateQuiz } from "../quiz.js";
import { confirmDialog, el, notice, textField, whileBusy } from "../ui.js";

const TYPE_LABELS = {
  "multiple-choice": "Multiple choice",
  "true-false": "True or false",
  "short-answer": "Short answer",
};
const capitalise = (word) => word[0].toUpperCase() + word.slice(1);
const questions = (count) => `${count} ${count === 1 ? "question" : "questions"}`;

/** "Last score: 70%" for the latest time the quiz was taken. */
function lastScore(run) {
  if (!run) return "Not taken yet";
  if (run.average === null) return "Last score: not graded yet";
  const percent = `${Math.round(run.average * 100)}%`;
  return run.graded < run.total ? `Last score: ${percent} (not all graded)` : `Last score: ${percent}`;
}

export async function renderQuizTab({ user, subjectId, signal }) {
  const topic = textField({ label: "Topic (optional)", autocomplete: "off", maxLength: 100 });
  const difficulty = el(
    "select",
    { id: "quiz-difficulty" },
    ...DIFFICULTIES.map((level) => el("option", { value: level }, capitalise(level))),
  );
  difficulty.value = "medium";
  const count = textField({ label: "Number of questions", type: "number", min: "1", max: "10", step: "1", value: "5" });
  const boxes = QUESTION_TYPES.map((type) => el("input", { type: "checkbox", value: type, checked: true }));
  const fields = el(
    "fieldset",
    { class: "stack" },
    topic.wrapper,
    el("div", {}, el("label", { htmlFor: difficulty.id }, "Difficulty"), difficulty),
    count.wrapper,
    el(
      "fieldset",
      {},
      el("legend", {}, "Question types"),
      ...boxes.map((box) => el("label", { class: "option" }, box, TYPE_LABELS[box.value])),
    ),
  );
  const make = el("button", { type: "submit", class: "button-primary" }, "Make quiz");
  const cancel = el("button", { type: "button", hidden: true }, "Cancel");
  const spinner = el("span", { class: "spinner", "aria-hidden": "true", hidden: true });
  const status = el("p", { role: "status" });
  const messages = el("div");
  const arriving = el("ol", { "aria-label": "Questions made so far", hidden: true });
  const form = el("form", { class: "stack", noValidate: true }, fields, el("div", { class: "row" }, make, cancel, spinner));
  const list = el("div");
  const source = el("p", { class: "muted small" });

  /** Redraws the quizzes. Returns their delete buttons in the order shown. */
  async function renderList() {
    const quizzes = await listQuizzes(user.id, subjectId);
    const progress = await listProgress(user.id, subjectId);
    const runs = scoreHistory(progress.questions, progress.attempts);
    const buttons = [];
    const items = quizzes.map((quiz) => {
      const date = new Date(quiz.createdAt).toLocaleString();
      const button = el(
        "button",
        { type: "button", class: "button-danger", "aria-label": `Delete quiz from ${date}`, onclick: () => remove(quiz, date) },
        "Delete",
      );
      buttons.push(button);
      return el(
        "li",
        {},
        el(
          "div",
          {},
          el("a", { href: `#/quizzes/${quiz.id}` }, `${capitalise(quiz.difficulty)} quiz, ${date}`),
          el(
            "div",
            { class: "muted small" },
            `${questions(quiz.questionCount)} · ${lastScore(runs.find((run) => run.quizId === quiz.id))}`,
          ),
        ),
        button,
      );
    });
    list.replaceChildren(
      items.length
        ? el("ul", { class: "list", "aria-label": "Quizzes" }, ...items)
        : el("p", { class: "muted" }, "No quizzes yet."),
    );
    return buttons;
  }

  async function remove(quiz, date) {
    const confirmed = await confirmDialog({
      title: "Delete quiz?",
      message: `The ${quiz.difficulty} quiz from ${date} and your answers to it will be deleted. This cannot be undone.`,
      confirmLabel: "Delete",
    });
    if (!confirmed || signal.aborted || localStorage.getItem(USER_KEY) !== user.id) return;
    let position = 0;
    try {
      position = (await listQuizzes(user.id, subjectId)).findIndex(({ id }) => id === quiz.id);
      await deleteQuiz(user.id, quiz.id);
      messages.replaceChildren();
      status.textContent = "Quiz deleted.";
    } catch (error) {
      console.error(error);
      messages.replaceChildren(notice("danger", "The quiz could not be deleted. Reload and try again."));
    }
    const buttons = await renderList();
    if (!signal.aborted) (buttons[Math.min(Math.max(position, 0), buttons.length - 1)] ?? make).focus();
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const types = boxes.filter((box) => box.checked).map((box) => box.value);
    const number = count.input.value;
    const problem = quizFormError({ count: number, types });
    messages.replaceChildren(...(problem ? [notice("danger", problem)] : []));
    if (problem) return;

    const stop = new AbortController();
    cancel.onclick = () => stop.abort();
    const total = Number(number);
    let quizId = null;
    const made = []; // ids of the questions saved
    let removed = 0;
    fields.disabled = true;
    make.disabled = true;
    cancel.hidden = false;
    spinner.hidden = false;
    arriving.replaceChildren();
    arriving.hidden = true;
    status.textContent = `Question 1 of ${total}`;
    cancel.focus();
    const summary = () => {
      const kept = made.length - removed;
      return `${kept} of ${questions(total)} ${kept === 1 || total === 1 ? "was" : "were"} made.`;
    };
    /** Questions go with their file, so count what the quiz still holds. */
    async function recount() {
      if (!made.length) return;
      const current = quizId ? await getQuiz(user.id, quizId).catch(() => null) : null;
      const left = new Set(current?.questions.map((question) => question.id));
      removed = made.filter((id) => !left.has(id)).length;
      if (!left.size) quizId = null;
      made.forEach((id, index) => (arriving.children[index].hidden = !left.has(id)));
      if (removed) {
        messages.append(notice("warning", `${questions(removed)} went with a file that was deleted.`));
      }
    }
    try {
      const result = await whileBusy(() =>
        generateQuiz({
          userId: user.id,
          subjectId,
          topic: topic.input.value,
          difficulty: difficulty.value,
          count: total,
          types,
          signal: AbortSignal.any([signal, stop.signal]),
          onProgress: (current) => {
            status.textContent = `Question ${current} of ${total}`;
          },
          onNotice: (text) => messages.append(notice("warning", text)),
          onQuestion: (question) => {
            made.push(question.id);
            quizId = question.quizId;
            arriving.hidden = false;
            const badge = question.documentId
              ? null
              : el("span", { class: "badge badge-warning" }, "Not from your material");
            arriving.append(el("li", { class: "user-text" }, `${question.prompt} `, badge));
          },
        }),
      );
      if (signal.aborted) return;
      await recount();
      status.textContent = summary();
      if (result.error) messages.append(notice("danger", result.error.message));
    } catch (error) {
      if (signal.aborted) return;
      await recount();
      if (error.name === "AbortError") {
        status.textContent = `Cancelled. ${summary()}`;
      } else {
        console.error(error);
        status.textContent = summary();
        messages.append(notice("danger", "The quiz could not be made. Reload and try again."));
      }
    }
    fields.disabled = false;
    make.disabled = false;
    cancel.hidden = true;
    spinner.hidden = true;
    await renderList();
    if (signal.aborted) return;
    if (quizId) status.append(" ", el("a", { href: `#/quizzes/${quizId}` }, "Take the quiz"));
    if (document.activeElement === document.body) make.focus();
  });

  const indexed = await listChunks(user.id, subjectId, { embedModel: getSettings().embedModel });
  source.textContent = indexed.length
    ? "Questions are made from your indexed files. Stay on this page while they are made."
    : "No indexed files, so questions come from the model's own knowledge and are marked “Not from your material”. " +
      "Stay on this page while they are made.";
  await renderList();

  return el(
    "section",
    { class: "stack" },
    el("h2", {}, "Quiz"),
    source,
    form,
    status,
    messages,
    arriving,
    el("h3", {}, "Your quizzes"),
    list,
  );
}
