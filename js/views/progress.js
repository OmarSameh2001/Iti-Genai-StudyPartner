// The Progress tab: scores, weak topics and tasks done.
import { listProgress, listTasks } from "../db.js";
import { overallScore, percent, scoreHistory, topicStats } from "../logic.js";
import { el } from "../ui.js";

function table(label, headings, rows) {
  return el(
    "div",
    { class: "table-scroll" },
    el(
      "table",
      { "aria-label": label },
      el("thead", {}, el("tr", {}, ...headings.map((heading) => el("th", { scope: "col" }, heading)))),
      el("tbody", {}, ...rows.map((cells) => el("tr", {}, ...cells.map((cell) => el("td", {}, cell))))),
    ),
  );
}

export async function renderProgress({ user, subjectId }) {
  const [{ questions, attempts }, tasks] = await Promise.all([
    listProgress(user.id, subjectId),
    listTasks(user.id, subjectId),
  ]);
  const section = el("section", { class: "stack" }, el("h2", {}, "Progress"));
  const quizLink = (text) => el("a", { href: `#/subjects/${subjectId}/quiz` }, text);

  if (!attempts.length && !tasks.length) {
    section.append(
      el(
        "p",
        { class: "muted" },
        "Nothing to show yet. ",
        quizLink("Take a quiz"),
        " or ",
        el("a", { href: `#/subjects/${subjectId}/tasks` }, "make a task"),
        ".",
      ),
    );
    return section;
  }

  const topics = topicStats(questions, attempts);
  const score = overallScore(topics);
  const done = tasks.filter((task) => task.status === "done").length;
  const ungraded = attempts.filter((attempt) => attempt.score === null).length;

  const meter = (label, value, max, text) =>
    el(
      "div",
      { class: "card" },
      el("h3", {}, label),
      el("p", { class: "display" }, text),
      el("progress", { value, max, "aria-label": label }),
    );
  section.append(
    el(
      "div",
      { class: "grid" },
      score === null
        ? el("div", { class: "card" }, el("h3", {}, "Overall score"), el("p", {}, "No graded answers yet."))
        : meter("Overall score", score, 1, percent(score)),
      tasks.length
        ? meter("Tasks done", done, tasks.length, `${done} of ${tasks.length}`)
        : el("div", { class: "card" }, el("h3", {}, "Tasks done"), el("p", {}, "No tasks yet.")),
    ),
  );
  if (ungraded) {
    const text =
      ungraded === 1
        ? "1 answer is not graded and is not counted in the scores."
        : `${ungraded} answers are not graded and are not counted in the scores.`;
    section.append(el("p", { class: "notice notice-warning" }, text));
  }

  if (topics.length) {
    section.append(
      el("h3", {}, "Topics"),
      table(
        "Topics",
        ["Topic", "Average", "Questions answered", "Strength"],
        topics.map(({ topic, average, answered, weak }) => [
          topic,
          percent(average),
          String(answered),
          weak ? el("span", { class: "badge badge-warning" }, "Weak") : "Good",
        ]),
      ),
    );
  }

  const history = scoreHistory(questions, attempts);
  if (history.length) {
    section.append(
      el("h3", {}, "Score history"),
      table(
        "Score history",
        ["Date", "Score", "Quiz"],
        history.map(({ quizId, createdAt, average, graded, total }) => {
          const date = new Date(createdAt).toLocaleString();
          let result = "Not graded";
          if (graded) result = graded < total ? `${percent(average)} (${graded} of ${total} graded)` : percent(average);
          const link = el("a", { href: `#/quizzes/${quizId}`, "aria-label": `Open quiz taken ${date}` }, "Open quiz");
          return [date, result, link];
        }),
      ),
    );
  }

  section.append(el("p", {}, "New quizzes lean towards your weak topics. ", quizLink("Go to the Quiz tab")));
  return section;
}
