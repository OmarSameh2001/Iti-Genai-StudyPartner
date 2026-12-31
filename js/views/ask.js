// The Ask tab: a chat about the subject's files. The conversation is kept only
// while the tab is showing.
import { answerSources, askQuestion, indexState } from "../ask.js";
import { sourceLabel } from "../logic.js";
import { el, notice, whileBusy } from "../ui.js";

const SEARCHING = "Searching your material…";
const WRITING = "Writing the answer (the first one can take a minute)…";
const NO_INDEX = {
  none: "Ask answers from your files, and none in this subject is indexed yet. ",
  "other-model":
    "The files in this subject were indexed with a different embedding model from the one in Settings. " +
    "Index them again, or choose that model in Settings. ",
};

function explain(state, subjectId) {
  return el(
    "p",
    { class: "notice" },
    NO_INDEX[state],
    el("a", { href: `#/subjects/${subjectId}/material` }, "Go to Material"),
  );
}

/** The warning for numbers found in no source, or "" when there are none. */
function doubt(numbers) {
  if (!numbers?.length) return "";
  const list = new Intl.ListFormat("en").format(numbers);
  return `Check this answer: ${list} ${numbers.length === 1 ? "is" : "are"} not in your material.`;
}

// No live role of its own: it is read out with the finished answer.
const warningBox = (text) => el("div", { class: "notice notice-warning" }, text);

function sourceList({ sources, cited }) {
  return el(
    "div",
    { class: "sources" },
    el("div", {}, cited ? "Sources" : "Closest parts of your material"),
    ...sources.map((source) =>
      el(
        "details",
        {},
        el("summary", {}, `[${source.n}] ${sourceLabel(source)}`),
        el("blockquote", { class: "user-text" }, source.text),
      ),
    ),
  );
}

export async function renderAsk({ user, subjectId, signal }) {
  const heading = el("h2", {}, "Ask");
  const state = await indexState(user.id, subjectId);
  if (state !== "ready") return el("section", { class: "stack" }, heading, explain(state, subjectId));

  const history = []; // { question, answer }
  let running = null; // AbortController of the answer being written
  const log = el("div", { class: "chat", role: "group", "aria-label": "Conversation" });
  const progress = el("div", { class: "row muted small", role: "status" });
  // The conversation is not a live region, or every new word would be read out.
  const announcer = el("div", { class: "visually-hidden", role: "status" });
  const problems = el("div");
  const input = el("textarea", {
    id: "ask-question",
    rows: 3,
    maxLength: 1000,
    "aria-describedby": "ask-hint",
    onkeydown: (event) => {
      if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      form.requestSubmit();
    },
  });
  const askButton = el("button", { type: "submit", class: "button-primary" }, "Ask");
  const stopButton = el("button", { type: "button", hidden: true, onclick: () => running?.abort() }, "Stop");
  const form = el(
    "form",
    { onsubmit: send },
    el("label", { htmlFor: input.id }, "Your question"),
    input,
    el("p", { class: "muted small", id: "ask-hint" }, "Enter sends. Shift+Enter makes a new line."),
    el("div", { class: "row" }, askButton, stopButton),
  );

  function showProgress(text) {
    progress.replaceChildren(
      ...(text ? [el("span", { class: "spinner", "aria-hidden": "true" }), el("span", {}, text)] : []),
    );
  }

  async function send(event) {
    event.preventDefault();
    const question = input.value.trim();
    if (running) return;
    if (!question) return input.focus();

    running = new AbortController();
    const stop = AbortSignal.any([running.signal, signal]);
    const asked = el(
      "div",
      { class: "message message-user" },
      el("span", { class: "visually-hidden" }, "You: "),
      question,
    );
    const answer = el("span");
    const reply = el("div", { class: "message", hidden: true }, el("span", { class: "visually-hidden" }, "Answer: "), answer);
    let given = []; // the sources the model was given
    log.append(asked, reply);
    input.value = "";
    problems.replaceChildren();
    announcer.textContent = "";
    // A disabled button would drop the focus.
    if (document.activeElement === askButton) input.focus();
    askButton.disabled = true;
    stopButton.hidden = false;
    showProgress(SEARCHING);

    try {
      const result = await whileBusy(() =>
        askQuestion({
          userId: user.id,
          subjectId,
          question,
          history,
          signal: stop,
          onSources: (sources) => {
            given = sources;
            showProgress(WRITING);
          },
          onText: (text) => {
            if (stop.aborted) return;
            answer.textContent = text;
            reply.hidden = !text;
          },
        }),
      );
      if (signal.aborted) return;
      if (result.status === "no-index") {
        // The files or the embedding model changed since the tab was opened.
        const now = await indexState(user.id, subjectId);
        if (signal.aborted) return;
        asked.remove();
        reply.remove();
        input.value = question;
        const why = now === "ready" ? "none" : now;
        problems.replaceChildren(explain(why, subjectId));
        announcer.textContent = NO_INDEX[why];
        return;
      }
      answer.textContent = result.text;
      reply.hidden = false;
      const cut = result.cutShort ? "The answer was cut short." : "";
      if (cut) reply.append(el("div", { class: "muted small" }, cut));
      const warning = doubt(result.unsupported);
      if (warning) reply.append(warningBox(warning));
      if (result.sources.length) reply.append(sourceList(result));
      if (result.status === "answered") history.push({ question, answer: result.reply });
      announcer.textContent = ["Answer:", result.text, cut, warning].filter(Boolean).join(" ");
    } catch (error) {
      if (signal.aborted) return;
      if (stop.aborted) {
        const text = answer.textContent;
        reply.hidden = false;
        reply.append(
          el(
            "div",
            { class: "muted small" },
            text ? "Stopped. This answer is not complete." : "Stopped before an answer was written.",
          ),
        );
        let warning = "";
        if (text) {
          const found = answerSources(text, given, question);
          answer.textContent = found.text;
          warning = doubt(found.unsupported);
          if (warning) reply.append(warningBox(warning));
          reply.append(sourceList(found));
          history.push({ question, answer: text });
        } else if (!input.value) input.value = question;
        announcer.textContent = ["Answer stopped.", warning].filter(Boolean).join(" ");
      } else {
        console.error(error);
        asked.remove();
        reply.remove();
        // Unless the next question is already being typed.
        if (!input.value) input.value = question;
        const message = error.name === "OllamaError" ? error.message : "The question could not be answered. Try again.";
        const box = notice("danger", message);
        box.classList.add("user-text");
        problems.replaceChildren(box);
      }
    } finally {
      running = null;
      if (!signal.aborted) {
        showProgress("");
        const focusLost = document.activeElement === stopButton || document.activeElement === document.body;
        askButton.disabled = false;
        stopButton.hidden = true;
        if (focusLost) input.focus();
      }
    }
  }

  return el("section", { class: "stack" }, heading, log, progress, announcer, problems, form);
}
