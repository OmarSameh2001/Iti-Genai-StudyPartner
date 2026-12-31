// Router. Checks for a logged-in user before any page renders.
import { getCurrentUser, logout, USER_KEY } from "./auth.js";
import { NotFoundError } from "./db.js";
import { keepIndexingFor } from "./ingest.js";
import { parseRoute } from "./logic.js";
import { el, notice } from "./ui.js";
import { renderLogin } from "./views/login.js";
import { renderQuiz } from "./views/quiz.js";
import { renderRegister } from "./views/register.js";
import { clearHealth, updateHealth } from "./views/settings.js";
import { renderSubject } from "./views/subject.js";
import { renderSubjects } from "./views/subjects.js";

const RETURN_KEY = "study-partner:return-to"; // sessionStorage: page to open after login

const views = {
  login: renderLogin,
  register: renderRegister,
  subjects: renderSubjects,
  subject: renderSubject,
  quiz: renderQuiz,
  "not-found": renderNotFound,
};

const main = document.getElementById("main");
const brand = document.getElementById("brand");
const userNav = document.getElementById("user-nav");
let latest = 0;
let hadUser = false; // a user has been logged in since this page loaded
let page = null; // AbortController of the page on screen
let asked = null; // user and address of the latest call of route()
let shown = null; // user and address of the page in main

function renderNotFound() {
  return el(
    "div",
    { class: "stack" },
    el("h1", {}, "Page not found"),
    el("p", {}, "It may have been deleted. ", el("a", { href: "#/" }, "Go to your subjects")),
  );
}

function showHeader(user, routeName) {
  userNav.hidden = !user;
  if (!user) clearHealth();
  keepIndexingFor(user?.id ?? null);
  document.getElementById("current-user").textContent = user?.username ?? "";
  const subjectsLink = document.getElementById("nav-subjects");
  if (routeName === "subjects") subjectsLink.setAttribute("aria-current", "page");
  else subjectsLink.removeAttribute("aria-current");
  if (user) brand.href = "#/";
  else brand.removeAttribute("href");
}

/**
 * Renders the page for the current address. Views get { user, params, refresh,
 * signal }; the signal aborts when the page is left or drawn again.
 */
async function route() {
  const turn = ++latest;
  const target = parseRoute(location.hash);
  page?.abort();
  page = new AbortController();
  const { signal } = page;
  const where = `${localStorage.getItem(USER_KEY)} ${location.hash}`;
  // A page's own questions go with it. Settings belongs to the header, so a
  // redraw of the same page must not throw away what is being typed there.
  for (const dialog of document.querySelectorAll("dialog[open]")) {
    if (where !== asked || !dialog.hasAttribute("data-outlives-redraw")) dialog.close("");
  }
  asked = where;

  let content;
  try {
    const user = await getCurrentUser();
    if (turn !== latest) return;
    if (user) hadUser = true;
    if (!user && !target.open) {
      main.replaceChildren();
      showHeader(null);
      // After a logout the address is the previous user's page: not for the next one.
      if (hadUser) sessionStorage.removeItem(RETURN_KEY);
      else sessionStorage.setItem(RETURN_KEY, location.hash);
      location.replace("#/login");
      return;
    }
    if (user && target.open) {
      const next = sessionStorage.getItem(RETURN_KEY) || "#/";
      sessionStorage.removeItem(RETURN_KEY);
      location.replace(next);
      return;
    }
    showHeader(user, target.name);
    if (user) updateHealth(); // not awaited: the page does not wait for Ollama
    content = await views[target.name]({ user, params: target.params, refresh: route, signal });
  } catch (error) {
    if (turn !== latest) return; // most likely the abort of a page already left
    if (error instanceof NotFoundError) {
      content = renderNotFound();
    } else {
      console.error(error);
      content = el(
        "div",
        { class: "stack" },
        el("h1", {}, "Something went wrong"),
        notice("danger", "This page could not be loaded. Reload to try again."),
      );
    }
  }
  if (turn !== latest) return; // a newer page took over while this one loaded

  main.replaceChildren(content);
  const moved = where !== shown;
  shown = where;
  document.title = `${main.querySelector("h1")?.textContent ?? "Page"} · Study Partner`;
  // A redraw leaves focus alone in the header; focus that was in main is now on body.
  const focus = document.activeElement;
  if (turn > 1 && !main.contains(focus) && (moved || focus === document.body)) main.focus();
}

document.getElementById("logout").addEventListener("click", () => {
  logout();
  sessionStorage.removeItem(RETURN_KEY);
  location.hash = "#/login";
});

window.addEventListener("hashchange", route);
// Logging in or out in another tab applies here too.
window.addEventListener("storage", (event) => {
  if (event.key === USER_KEY || event.key === null) route();
});

route();
