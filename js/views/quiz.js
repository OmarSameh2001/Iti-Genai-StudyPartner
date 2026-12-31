// Taking a quiz and reviewing it. Model and file text goes in as text only.
import { USER_KEY } from "../auth.js";
import { addAttempts, getChunk, getQuiz, NotFoundError, updateAttempt } from "../db.js";
import { gradeChoice, isNonAnswer, sourceLabel } from "../logic.js";
import { ANSWER_MAX, gradeAttempt, NO_ANSWER_FEEDBACK } from "../quiz.js";
import { confirmDialog, el, notice, whileBusy } from "../ui.js";

const VERDICTS = new Map([
  [1, { text: "✓ Correct", badge: "badge badge-success" }],
  [0.5, { text: "◐ Partly correct", badge: "badge badge-warning" }],
  [0, { text: "✗ Wrong", badge: "badge badge-danger" }],
  [null, { text: "Not graded yet", badge: "badge badge-info" }],
]);
const SCORE_LABELS = new Map([
  [0, "0 (wrong)"],
  [0.5, "0.5 (partly correct)"],
  [1, "1 (correct)"],
]);

const notMaterial = (question) =>
  question.documentId ? null : el("p", {}, el("span", { class: "badge badge-warning" }, "Not from your material"));

const line = (label, text) => el("p", { class: "user-text" }, el("strong", {}, `${label}: `), text);

/** The newest run through the quiz: its attempts by question id, or null. */
function latestRun(attempts) {
  if (!attempts.length) return null;
  const newest = Math.max(...attempts.map((attempt) => attempt.createdAt));
  return new Map(attempts.filter((a) => a.createdAt === newest).map((a) => [a.questionId, a]));
}

export async function renderQuiz({ user, params, refresh, signal }) {
  // Throws NotFoundError for a deleted quiz or another user's; the router handles it.
  const data = await getQuiz(user.id, params.id);
  const { quiz, subject } = data;
  const body = el("div", { class: "stack" });
  let grading = null; // AbortController of the grading under way
  let review = null; // what the review on screen needs to update itself

  /** The quiz again from storage. When it is gone, the router shows that instead. */
  async function reload() {
    try {
      return await getQuiz(user.id, quiz.id);
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
      if (!signal.aborted) refresh();
      return null;
    }
  }

  /* ---------- Taking ---------- */

  function showForm(questions) {
    const messages = el("div");
    const submit = el("button", { type: "submit", class: "button-primary" }, "Submit answers");
    const inputs = new Map();

    const items = questions.map((question, index) => {
      let controls;
      if (question.type === "short-answer") {
        const answer = el("textarea", { id: `answer-${question.id}`, maxLength: ANSWER_MAX });
        inputs.set(question.id, () => answer.value.trim());
        controls = [el("label", { htmlFor: answer.id }, "Your answer"), answer];
      } else {
        const radios = question.options.map((option) =>
          el("input", { type: "radio", name: `question-${question.id}`, value: option }),
        );
        inputs.set(question.id, () => radios.find((radio) => radio.checked)?.value ?? "");
        controls = radios.map((radio) => el("label", { class: "option user-text" }, radio, radio.value));
      }
      return el(
        "fieldset",
        { class: "card" },
        // The legend names the group; what is seen below repeats it with more room.
        el("legend", { class: "visually-hidden" }, `Question ${index + 1}: ${question.prompt}`),
        el("h2", { class: "user-text", "aria-hidden": "true" }, `Question ${index + 1} of ${questions.length}`),
        el("p", { class: "user-text", "aria-hidden": "true" }, question.prompt),
        notMaterial(question),
        ...controls,
      );
    });

    const form = el("form", { class: "stack", noValidate: true }, ...items, messages, el("div", { class: "row" }, submit));
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const answers = questions.map((question) => ({ question, userAnswer: inputs.get(question.id)() }));
      const missing = answers.filter(({ userAnswer }) => !userAnswer).length;
      if (missing) {
        const sure = await confirmDialog({
          title: "Submit with unanswered questions?",
          message: `${missing} of ${questions.length} unanswered. An unanswered question counts as wrong.`,
          confirmLabel: "Submit anyway",
        });
        if (!sure) return;
      }
      if (signal.aborted || localStorage.getItem(USER_KEY) !== user.id) return;
      submit.disabled = true;
      try {
        await save(answers);
      } catch (error) {
        console.error(error);
        messages.replaceChildren(notice("danger", "Your answers could not be saved. Reload and try again."));
        submit.disabled = false;
      }
    });
    body.replaceChildren(form);
  }

  async function save(answers) {
    const records = answers.map(({ question, userAnswer }) => {
      const record = { questionId: question.id, userAnswer, score: null, feedback: "" };
      if (question.type !== "short-answer") record.score = gradeChoice(question, userAnswer);
      else if (isNonAnswer(userAnswer)) Object.assign(record, { score: 0, feedback: NO_ANSWER_FEEDBACK });
      return record;
    });
    let removed = false;
    try {
      await addAttempts(user.id, quiz.id, records);
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
      // A file was deleted while the quiz was open, and its questions with it.
      const current = await reload();
      if (!current) return;
      const left = new Set(current.questions.map((question) => question.id));
      await addAttempts(user.id, quiz.id, records.filter((record) => left.has(record.questionId)));
      removed = true;
    }
    const current = await reload();
    if (!current || signal.aborted) return;
    await showReview(current, removed);
    if (signal.aborted) return;
    body.querySelector("h2").focus();
    grade(current);
  }

  /* ---------- Review ---------- */

  async function showReview({ questions, attempts }, removed = false) {
    const run = latestRun(attempts);
    const chunks = new Map();
    for (const { chunkId } of questions) {
      if (chunkId) chunks.set(chunkId, await getChunk(user.id, chunkId));
    }
    if (signal.aborted) return;

    const score = el("h3", { class: "display user-text" });
    const pending = el("p", { class: "muted" });
    const progress = el("p", { role: "status" });
    const messages = el("div");
    const gradeButton = el("button", { type: "button", class: "button-primary" }, "Grade answers");
    gradeButton.onclick = async () => {
      const current = await reload();
      if (current && !signal.aborted) grade(current);
    };
    const cancel = el("button", { type: "button", onclick: () => grading?.abort() }, "Cancel grading");
    const again = el("button", { type: "button" }, "Take again");
    again.onclick = async () => {
      grading?.abort();
      const current = await reload();
      if (!current || signal.aborted) return;
      review = null;
      showForm(current.questions);
      body.querySelector("input, textarea")?.focus();
    };
    const verdicts = new Map();
    const feedbacks = new Map();
    const overrides = new Map();

    function showScore() {
      const scores = [...run.values()].map((attempt) => attempt.score);
      const graded = scores.filter((value) => value !== null);
      const total = graded.reduce((sum, value) => sum + value, 0);
      const open = scores.length - graded.length;
      score.textContent = open
        ? `Score so far: ${total} of ${graded.length} graded`
        : `Score: ${total} of ${scores.length} (${scores.length ? Math.round((total / scores.length) * 100) : 0}%)`;
      pending.textContent = open ? `${open} ${open === 1 ? "answer is" : "answers are"} not graded yet.` : "";
      pending.hidden = !open;
      // A button that is about to be hidden hands its focus to one that stays.
      const focused = document.activeElement;
      gradeButton.hidden = !open || Boolean(grading);
      cancel.hidden = !grading;
      if ((focused === gradeButton || focused === cancel) && focused.hidden) {
        [gradeButton, cancel, again].find((button) => !button.hidden).focus();
      }
    }

    function update(attempt) {
      run.set(attempt.questionId, attempt);
      const verdict = VERDICTS.get(attempt.score);
      const badge = verdicts.get(attempt.questionId);
      badge.textContent = verdict.text;
      badge.className = verdict.badge;
      const feedback = feedbacks.get(attempt.questionId);
      feedback.replaceChildren(el("strong", {}, "Feedback: "), attempt.feedback);
      feedback.hidden = !attempt.feedback;
      for (const radio of overrides.get(attempt.questionId) ?? []) radio.checked = Number(radio.value) === attempt.score;
      showScore();
    }

    function sourceOf(question) {
      if (!question.documentId) return null;
      const chunk = chunks.get(question.chunkId);
      if (!question.filename || !chunk) {
        const name = question.filename ? `Source: ${question.filename}. ` : "";
        return el("p", { class: "muted small user-text" }, `${name}The passage is no longer available.`);
      }
      return el(
        "details",
        {},
        el("summary", { class: "user-text" }, `Source: ${sourceLabel(question)}`),
        el("p", { class: "message" }, chunk.text),
      );
    }

    /** The radios with which the user may change the model's score. */
    function override(question) {
      const radios = [...SCORE_LABELS.keys()].map((value) => {
        const radio = el("input", { type: "radio", name: `score-${question.id}`, value: String(value) });
        radio.onchange = async () => {
          if (localStorage.getItem(USER_KEY) !== user.id) return;
          try {
            const saved = await updateAttempt(user.id, run.get(question.id).id, { score: value });
            if (signal.aborted) return;
            update(saved);
            progress.textContent = score.textContent;
          } catch (error) {
            console.error(error);
            messages.replaceChildren(notice("danger", "The score could not be saved. Reload and try again."));
          }
        };
        return radio;
      });
      overrides.set(question.id, radios);
      const labels = radios.map((radio) =>
        el("label", { class: "option" }, radio, SCORE_LABELS.get(Number(radio.value))),
      );
      return el("fieldset", {}, el("legend", {}, "Change the score"), el("div", { class: "row" }, ...labels));
    }

    function answerOf(question, attempt) {
      if (question.type === "short-answer") {
        return [
          line("Your answer", attempt?.userAnswer || "(none)"),
          line("Model answer", question.answer),
          attempt ? override(question) : null,
        ];
      }
      const options = question.options.map((option) => {
        const right = option === question.answer;
        const chosen = option === attempt?.userAnswer;
        const marks = [chosen ? "your answer" : null, right ? "right answer" : null].filter(Boolean);
        const kind = right ? " option-correct" : chosen ? " option-wrong" : "";
        return el(
          "li",
          { class: `option user-text${kind}` },
          option,
          marks.length ? el("strong", {}, ` (${marks.join(", ")})`) : null,
        );
      });
      return [
        el("ul", { class: "options", "aria-label": "Options" }, ...options),
        line("Right answer", question.answer),
        attempt && !attempt.userAnswer ? el("p", { class: "muted" }, "You did not answer this.") : null,
      ];
    }

    const items = questions.map((question, index) => {
      const attempt = run.get(question.id);
      const verdict = el("span", {}, attempt ? "" : "Not answered this time");
      const feedback = el("p", { class: "user-text", hidden: true });
      verdicts.set(question.id, verdict);
      feedbacks.set(question.id, feedback);
      return el(
        "section",
        { class: "card", "aria-label": `Question ${index + 1}` },
        el("h3", {}, `Question ${index + 1}`),
        el("p", {}, verdict),
        notMaterial(question),
        el("p", { class: "user-text" }, question.prompt),
        ...answerOf(question, attempt).filter(Boolean),
        feedback,
        line("Explanation", question.explanation),
        sourceOf(question),
      );
    });

    const numberOf = (id) => questions.findIndex((question) => question.id === id) + 1;
    review = { run, update, showScore, numberOf, score, progress, messages, overrides };
    for (const attempt of run.values()) {
      if (verdicts.has(attempt.questionId)) update(attempt);
    }
    showScore();
    body.replaceChildren(
      el("h2", { tabIndex: -1 }, "Results"),
      ...(removed
        ? [notice("warning", "A file was deleted while you were taking the quiz. Its questions were removed.")]
        : []),
      score,
      pending,
      el("div", { class: "row" }, gradeButton, cancel, again),
      progress,
      messages,
      ...items,
    );
  }

  /** Grades the short answers still open, one at a time, saving each. */
  async function grade({ questions }) {
    const view = review;
    const open = questions.filter((q) => q.type === "short-answer" && view.run.get(q.id)?.score === null);
    if (!open.length || grading) return;
    const stop = new AbortController();
    const either = AbortSignal.any([signal, stop.signal]);
    grading = stop;
    // The model's score would otherwise land on top of the user's.
    const lock = (question, locked) => {
      for (const radio of view.overrides.get(question.id) ?? []) radio.disabled = locked;
    };
    for (const question of open) lock(question, true);
    view.messages.replaceChildren();
    view.showScore();
    const problems = new Set();
    let graded = ""; // said once, with whatever is announced next
    try {
      await whileBusy(async () => {
        for (const [index, question] of open.entries()) {
          view.progress.textContent = `${graded}Grading answer ${index + 1} of ${open.length}…`;
          graded = "";
          try {
            const saved = await gradeAttempt({
              userId: user.id,
              quizId: quiz.id,
              question,
              attempt: view.run.get(question.id),
              signal: either,
            });
            if (either.aborted) return;
            view.update(saved);
            lock(question, false);
            const verdict = VERDICTS.get(saved.score).text.replace(/^\S /, "");
            graded = `Question ${view.numberOf(question.id)}: ${verdict}. `;
          } catch (error) {
            if (either.aborted || error.name === "AbortError") return;
            if (error instanceof NotFoundError) {
              problems.add("Part of this quiz was deleted. Reload the page.");
            } else if (error.name === "OllamaError") {
              problems.add(error.message);
              if (error.code === "unreachable" || error.code === "model-missing") return;
            } else {
              console.error(error);
              problems.add("An answer could not be graded. Try again.");
            }
          }
        }
      });
    } finally {
      grading = null;
      for (const question of open) lock(question, false);
      if (!signal.aborted && review === view) {
        view.messages.replaceChildren(...[...problems].map((text) => notice("danger", text)));
        view.showScore();
        view.progress.textContent = `${graded}${stop.signal.aborted ? "Grading cancelled." : view.score.textContent}`;
      }
    }
  }

  if (!data.questions.length) body.append(el("p", {}, "This quiz has no questions left."));
  else if (latestRun(data.attempts)) await showReview(data);
  else showForm(data.questions);

  return el(
    "div",
    { class: "stack" },
    el("p", {}, el("a", { href: `#/subjects/${subject.id}/quiz` }, "Back to quizzes")),
    el("h1", { class: "user-text" }, `Quiz: ${subject.name}`),
    el("p", { class: "muted" }, `Difficulty: ${quiz.difficulty} · made ${new Date(quiz.createdAt).toLocaleString()}`),
    body,
  );
}
