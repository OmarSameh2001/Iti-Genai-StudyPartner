// The Tasks tab. The list is never drawn again while it is showing: cards are
// added, changed and removed one at a time, so typed answers stay put.
import { USER_KEY } from "../auth.js";
import { deleteTask, getChunk, listTasks, NotFoundError, updateTask } from "../db.js";
import { taskCountError, TASKS_MAX } from "../logic.js";
import { OllamaError } from "../ollama.js";
import { generateTask, taskSources } from "../tasks.js";
import { confirmDialog, el, notice, textField, whileBusy } from "../ui.js";

let cardCount = 0;

const tasksMade = (count) => (count === 1 ? "1 task was made." : `${count} tasks were made.`);

// Answers being written, so that a list drawn again waits for them.
const writing = new Set();

/**
 * Saves an answer as it is typed. One write runs at a time and the newest text
 * goes next, so writes stay in order. Whether the user is still logged in is
 * checked as the text arrives: what was typed just before a logout is saved.
 */
function answerSaver(userId, taskId, saved, report) {
  let latest = saved; // the newest text to save
  let running = false;

  async function write() {
    running = true;
    while (latest !== saved) {
      const text = latest;
      try {
        await updateTask(userId, taskId, { answer: text });
      } catch (error) {
        console.error(error);
        report(false);
        if (latest === text) break; // the next keystroke, or leaving the field, tries again
        continue;
      }
      saved = text;
      report(true);
    }
    running = false;
  }

  return (text) => {
    if (localStorage.getItem(USER_KEY) !== userId) return;
    latest = text;
    if (running || latest === saved) return;
    const work = write();
    writing.add(work);
    work.finally(() => writing.delete(work));
  };
}

export async function renderTasks({ user, subjectId, signal }) {
  const topic = textField({ label: "Topic (optional)", maxLength: 80, autocomplete: "off" });
  const count = textField({ label: "Number of tasks", type: "number", min: 1, max: TASKS_MAX, value: "1" });
  topic.wrapper.className = "field";
  count.wrapper.className = "field";
  const createButton = el("button", { type: "submit", class: "button-primary" }, "Create");
  const cancelButton = el("button", { type: "button", hidden: true, onclick: () => running?.abort() }, "Cancel");
  const spinner = el("span", { class: "spinner", "aria-hidden": "true", hidden: true });
  const status = el("p", { role: "status" });
  const messages = el("div");
  const list = el("div", { class: "stack" });
  const empty = el("p", { class: "muted" }, "No tasks yet. Create one above.");
  let running = null; // AbortController of the generation in progress

  const form = el(
    "form",
    { class: "card stack", noValidate: true, "aria-label": "New tasks", onsubmit: create },
    el("div", { class: "row" }, topic.wrapper, count.wrapper),
    el("p", { class: "muted small" }, "A task can take a minute or more. Leaving this tab stops the ones not yet made."),
    el("div", { class: "row" }, createButton, cancelButton, spinner),
  );

  /** Says what went wrong with a change to one task. */
  function report(error) {
    console.error(error);
    const text =
      error instanceof NotFoundError
        ? "That task is no longer there. Reload the page."
        : "That change could not be saved. Try again.";
    messages.replaceChildren(notice("danger", text));
  }

  const stillHere = () => !signal.aborted && localStorage.getItem(USER_KEY) === user.id;

  function card(task) {
    const id = `task-${++cardCount}`;
    let { status: state } = task;
    const badge = el("span");
    const toggle = el("button", { type: "button", onclick: toggleDone });
    const save = answerSaver(user.id, task.id, task.answer, showSaved);
    const keep = () => save(answer.value);
    const answer = el("textarea", {
      id: `${id}-answer`,
      value: task.answer,
      "aria-describedby": `${id}-saving`,
      oninput: keep,
      onblur: keep,
    });
    const saveStatus = el("span", { class: "muted small", role: "status" });
    const heading = el("h3", { class: "user-text", id }, task.topic);
    const node = el(
      "article",
      { class: "card stack", "aria-labelledby": id },
      el("div", { class: "row row-between" }, heading, badge),
      el(
        "p",
        { class: "small" },
        task.documentId
          ? el("span", { class: "muted user-text" }, `From ${task.filename}`)
          : el("span", { class: "badge badge-warning" }, "Not from your material"),
      ),
      el("p", { class: "user-text" }, task.instructions),
      el(
        "fieldset",
        { "aria-describedby": `${id}-hint` },
        el("legend", {}, "Checklist"),
        el("p", { class: "muted small", id: `${id}-hint` }, "Tick these to judge your own answer. Ticks are not saved."),
        ...task.checklist.map((item) =>
          el("label", { class: "option" }, el("input", { type: "checkbox" }), el("span", { class: "user-text" }, item)),
        ),
      ),
      el(
        "div",
        {},
        el("label", { htmlFor: answer.id }, "Your answer"),
        answer,
        el("p", { class: "muted small", id: `${id}-saving` }, "Saved as you type."),
      ),
      el(
        "div",
        { class: "row" },
        toggle,
        el("button", { type: "button", class: "button-danger", onclick: remove }, "Delete"),
        saveStatus,
      ),
    );

    function showState() {
      badge.className = state === "done" ? "badge badge-success" : "badge badge-info";
      badge.textContent = state === "done" ? "Done" : "Open";
      toggle.textContent = state === "done" ? "Reopen" : "Mark as done";
    }

    // Written only when it changes, so it is not announced at every keystroke.
    function showSaved(ok) {
      const text = ok ? "Saved" : "Error: Could not be saved";
      if (saveStatus.textContent === text) return;
      saveStatus.textContent = text;
      saveStatus.className = ok ? "muted small" : "error small";
    }

    async function toggleDone() {
      if (!stillHere()) return;
      const next = state === "done" ? "open" : "done";
      try {
        await updateTask(user.id, task.id, { status: next });
      } catch (error) {
        report(error);
        return;
      }
      state = next;
      messages.replaceChildren();
      showState();
    }

    async function remove() {
      const confirmed = await confirmDialog({
        title: "Delete task?",
        message: `The task "${task.topic}" and its answer will be deleted. This cannot be undone.`,
        confirmLabel: "Delete",
      });
      if (!confirmed || !stillHere()) return;
      try {
        await deleteTask(user.id, task.id);
      } catch (error) {
        report(error);
        return;
      }
      if (signal.aborted) return;
      // Focus moves to the task that takes this one's place.
      const next = node.nextElementSibling ?? node.previousElementSibling;
      node.remove();
      empty.hidden = list.childElementCount > 0;
      messages.replaceChildren();
      status.textContent = "Task deleted.";
      (next?.querySelector("textarea") ?? topic.input).focus();
    }

    showState();
    return node;
  }

  async function create(event) {
    event.preventDefault();
    if (running) return;
    const problem = taskCountError(count.input.value);
    count.setError(problem);
    if (problem) {
      count.input.focus();
      return;
    }
    const total = Number(count.input.value);
    const asked = topic.input.value.trim();
    running = new AbortController();
    const stop = AbortSignal.any([signal, running.signal]);
    createButton.disabled = topic.input.disabled = count.input.disabled = true;
    cancelButton.hidden = spinner.hidden = false;
    cancelButton.focus();
    messages.replaceChildren();
    status.textContent = `Making task 1 of ${total}…`;
    let made = 0;
    let outcome = "";
    try {
      await whileBusy(async () => {
        const pick = () => taskSources(user.id, subjectId, { topic: asked, count: total, signal: stop });
        let sources = await pick();
        while (made < total) {
          status.textContent = `Making task ${made + 1} of ${total}…`;
          const source = sources.length ? sources[made % sources.length] : null;
          let task;
          try {
            task = await generateTask({ userId: user.id, subjectId, topic: asked, signal: stop, source });
          } catch (error) {
            // Its file was deleted meanwhile: carry on with the material that is left.
            if (!(error instanceof NotFoundError) || !source || (await getChunk(user.id, source.id))) throw error;
            sources = await pick(); // throws if the whole subject is gone
            continue;
          }
          made += 1;
          if (signal.aborted) return;
          list.prepend(card(task));
          empty.hidden = true;
        }
      });
      outcome = tasksMade(made);
    } catch (error) {
      if (signal.aborted) return;
      if (error?.name === "AbortError") outcome = `Cancelled. ${tasksMade(made)}`;
      else {
        console.error(error);
        let text = "The task could not be made. Try again.";
        if (error instanceof OllamaError) text = error.message;
        else if (error instanceof NotFoundError) text = "This subject was deleted, so no task could be saved.";
        messages.replaceChildren(notice("danger", text));
        outcome = tasksMade(made);
      }
    }
    if (signal.aborted) return;
    running = null;
    status.textContent = outcome;
    const hadFocus = document.activeElement === cancelButton || document.activeElement === document.body;
    createButton.disabled = topic.input.disabled = count.input.disabled = false;
    cancelButton.hidden = spinner.hidden = true;
    if (hadFocus) createButton.focus();
  }

  await Promise.all(writing);
  for (const task of await listTasks(user.id, subjectId)) list.append(card(task));
  empty.hidden = list.childElementCount > 0;

  return el("section", { class: "stack" }, el("h2", {}, "Tasks"), form, status, messages, empty, list);
}
