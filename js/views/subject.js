import { getSubject } from "../db.js";
import { el } from "../ui.js";
import { renderAsk } from "./ask.js";
import { renderMaterial } from "./material.js";
import { renderProgress } from "./progress.js";
import { renderQuizTab } from "./quiz-tab.js";
import { renderTasks } from "./tasks.js";

const TABS = [
  { tab: "material", label: "Material", render: renderMaterial },
  { tab: "ask", label: "Ask", render: renderAsk },
  { tab: "quiz", label: "Quiz", render: renderQuizTab },
  { tab: "tasks", label: "Tasks", render: renderTasks },
  { tab: "progress", label: "Progress", render: renderProgress },
];

export async function renderSubject({ user, params, refresh, signal }) {
  // Throws NotFoundError for someone else's subject; the router handles it.
  const subject = await getSubject(user.id, params.id);
  const current = TABS.find(({ tab }) => tab === params.tab) ?? TABS[0];
  return el(
    "div",
    { class: "stack" },
    el("p", {}, el("a", { href: "#/" }, "Back to subjects")),
    el("h1", { class: "user-text" }, subject.name),
    el(
      "nav",
      { class: "tabs", "aria-label": "Subject" },
      ...TABS.map(({ tab, label }) => {
        const link = el("a", { href: `#/subjects/${subject.id}/${tab}` }, label);
        if (tab === current.tab) link.setAttribute("aria-current", "page");
        return link;
      }),
    ),
    await current.render({ user, subjectId: subject.id, refresh, signal }),
  );
}
