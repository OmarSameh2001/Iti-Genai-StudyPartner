// Theme choice: System (default), Light or Dark. Loaded as a plain script in
// <head> so the saved choice applies before the first paint.
(() => {
  const KEY = "study-partner:theme";

  function saved() {
    try {
      const choice = localStorage.getItem(KEY);
      return choice === "light" || choice === "dark" ? choice : "system";
    } catch {
      return "system"; // storage is blocked
    }
  }

  function apply(choice) {
    if (choice === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = choice;
  }

  apply(saved());

  document.addEventListener("DOMContentLoaded", () => {
    const select = document.getElementById("theme-switch");
    select.value = saved();

    select.addEventListener("change", () => {
      apply(select.value);
      try {
        localStorage.setItem(KEY, select.value);
      } catch {
        // storage is blocked: the choice lasts until the page closes
      }
    });

    // Follow a change made in another tab.
    window.addEventListener("storage", (event) => {
      if (event.key !== KEY && event.key !== null) return;
      select.value = saved();
      apply(select.value);
    });
  });
})();
