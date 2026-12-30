import { AuthError, login } from "../auth.js";
import { el, notice, textField } from "../ui.js";

export function renderLogin({ refresh }) {
  const username = textField({
    label: "Username",
    name: "username",
    autocomplete: "username",
    autocapitalize: "none",
    spellcheck: false,
  });
  const password = textField({
    label: "Password",
    name: "password",
    type: "password",
    autocomplete: "current-password",
  });
  const failure = el("div");
  const button = el("button", { type: "submit", class: "button-primary" }, "Log in");
  const form = el(
    "form",
    { class: "stack", noValidate: true },
    username.wrapper,
    password.wrapper,
    failure,
    el("div", { class: "row" }, button),
  );

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    failure.replaceChildren();
    username.setError(username.input.value.trim() ? null : "Enter a username.");
    password.setError(password.input.value ? null : "Enter a password.");
    const invalid = form.querySelector("[aria-invalid]");
    if (invalid) {
      invalid.focus();
      return;
    }

    button.disabled = true;
    try {
      await login(username.input.value, password.input.value);
      await refresh();
    } catch (error) {
      button.disabled = false;
      if (!(error instanceof AuthError)) console.error(error);
      const message = error instanceof AuthError ? error.message : "Could not log in. Try again.";
      failure.replaceChildren(notice("danger", message));
      username.input.focus();
    }
  });

  return el(
    "div",
    { class: "stack" },
    el("h1", {}, "Log in"),
    // The grid keeps the form to one column's width on wide screens.
    el("div", { class: "grid" }, el("div", { class: "card" }, form)),
    el("p", {}, "No account yet? ", el("a", { href: "#/register" }, "Create an account")),
  );
}
