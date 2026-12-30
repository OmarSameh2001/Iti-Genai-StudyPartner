import { AuthError, register } from "../auth.js";
import { passwordError, PASSWORD_MIN, usernameError } from "../logic.js";
import { el, notice, textField } from "../ui.js";

export function renderRegister({ refresh }) {
  const username = textField({
    label: "Username",
    hint: "3 to 30 letters, numbers, dots, dashes or underscores.",
    name: "username",
    autocomplete: "username",
    autocapitalize: "none",
    spellcheck: false,
  });
  const password = textField({
    label: "Password",
    hint: `At least ${PASSWORD_MIN} characters.`,
    name: "password",
    type: "password",
    autocomplete: "new-password",
  });
  const confirmation = textField({
    label: "Confirm password",
    name: "confirm-password",
    type: "password",
    autocomplete: "new-password",
  });
  const failure = el("div");
  const button = el("button", { type: "submit", class: "button-primary" }, "Create account");
  const form = el(
    "form",
    { class: "stack", noValidate: true },
    username.wrapper,
    password.wrapper,
    confirmation.wrapper,
    failure,
    el("div", { class: "row" }, button),
  );

  const focusFirstError = () => form.querySelector("[aria-invalid]")?.focus();

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    failure.replaceChildren();
    username.setError(usernameError(username.input.value));
    password.setError(passwordError(password.input.value));
    confirmation.setError(
      confirmation.input.value === password.input.value ? null : "The passwords do not match.",
    );
    if (form.querySelector("[aria-invalid]")) {
      focusFirstError();
      return;
    }

    button.disabled = true;
    try {
      await register(username.input.value, password.input.value);
      await refresh();
    } catch (error) {
      button.disabled = false;
      if (error instanceof AuthError && error.field === "username") {
        username.setError(error.message);
        focusFirstError();
      } else {
        console.error(error);
        failure.replaceChildren(notice("danger", "Could not create the account. Try again."));
        username.input.focus();
      }
    }
  });

  return el(
    "div",
    { class: "stack" },
    el("h1", {}, "Create an account"),
    notice(
      "warning",
      "A forgotten password cannot be reset. Logging in only hides pages and is not security: " +
        "anyone using this browser can still read what is stored in it.",
    ),
    el("div", { class: "grid" }, el("div", { class: "card" }, form)),
    el("p", {}, "Already have an account? ", el("a", { href: "#/login" }, "Log in")),
  );
}
