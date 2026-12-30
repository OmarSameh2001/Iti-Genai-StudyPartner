import { getSubject } from "../db.js";
import { el } from "../ui.js";
import { renderMaterial } from "./material.js";

export async function renderSubject({ user, params, refresh }) {
  // Throws NotFoundError for someone else's subject; the router handles it.
  const subject = await getSubject(user.id, params.id);
  return el(
    "div",
    { class: "stack" },
    el("p", {}, el("a", { href: "#/" }, "Back to subjects")),
    el("h1", { class: "user-text" }, subject.name),
    el(
      "nav",
      { class: "tabs", "aria-label": "Subject" },
      el("a", { href: `#/subjects/${subject.id}/material`, "aria-current": "page" }, "Material"),
    ),
    await renderMaterial({ user, subjectId: subject.id, refresh }),
  );
}
